// The sky over the house: the sun, the moon in its phase, stars, clouds and rain, and the light they give.
import * as THREE from "./three.module.min.js";
import { dice, moonTexture } from "./house-assets.js";

const COLORS = { night: ["#070c1c", "#1d2a4a"], dusk: ["#3d4f86", "#f2a071"], day: ["#5ea9e6", "#cfe8f8"] };
const mix = (a, b, share) => new THREE.Color(a).lerp(new THREE.Color(b), Math.min(1, Math.max(0, share)));
const smooth = (from, to, x) => THREE.MathUtils.smoothstep(x, from, to);

export function createSky(scene, host, textures) {
  const ambient = new THREE.HemisphereLight("#ffffff", "#8a9a7a", 1);
  const beam = new THREE.DirectionalLight("#ffffff", 1);
  beam.castShadow = true;
  beam.shadow.mapSize.set(1536, 1536);
  beam.shadow.bias = -0.0006;
  beam.shadow.normalBias = 0.05;
  const glowing = (color, size) => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: textures.glow, color, transparent: true,
      depthWrite: false, blending: THREE.AdditiveBlending }));
    sprite.scale.setScalar(size);
    return sprite;
  };
  const sun = new THREE.Group();
  const sunBall = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshBasicMaterial({ color: "#ffe27a" }));
  const sunGlow = glowing("#ffc24d", 7);
  sun.add(sunBall, sunGlow);
  const moon = new THREE.Group();
  const moonFace = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false }));
  moonFace.scale.setScalar(2.2);
  moonFace.renderOrder = 1;
  const moonGlow = glowing("#8fa8e8", 5);
  moon.add(moonGlow, moonFace);
  const stars = new THREE.Points(new THREE.BufferGeometry(),
    new THREE.PointsMaterial({ color: "#ffffff", size: 2, sizeAttenuation: false, transparent: true, depthWrite: false }));
  const clouds = Array.from({ length: 10 }, () => new THREE.Sprite(
    new THREE.SpriteMaterial({ map: textures.cloud, transparent: true, depthWrite: false })));
  const rain = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: "#a9c8e8", transparent: true, opacity: 0.55 }));
  rain.frustumCulled = false;
  const everything = [ambient, beam, beam.target, sun, moon, stars, rain, ...clouds];
  scene.add(...everything);

  let view = null; // the camera of the first view: the sky is painted for it
  let far = 1;
  let reach = 1;
  let phaseShown = null;
  const lit = new THREE.Vector3(); // where the light came from when shadows were last drawn

  // A place in the first picture (from -1 to 1 both ways), this far behind the house.
  function inSky(x, y, distance) {
    const direction = new THREE.Vector3(x, y, 0.5).unproject(view).sub(view.position).normalize();
    return view.position.clone().addScaledVector(direction, distance);
  }

  // size: { width, depth, height } of the house
  function place(camera, size) {
    view = camera;
    far = view.position.length() + Math.max(size.width, size.depth) * 1.1 + 6;
    const roll = dice(99);
    const places = [];
    for (let i = 0; i < 700; i += 1) {
      const angle = roll() * 6.283;
      const up = roll() * 1.15 - 0.25;
      const flat = Math.sqrt(Math.max(0, 1 - up * up));
      places.push(Math.cos(angle) * flat * far * 2, up * far * 2, Math.sin(angle) * flat * far * 2);
    }
    stars.geometry.setAttribute("position", new THREE.Float32BufferAttribute(places, 3));
    const unit = far * 0.033;
    sun.scale.setScalar(unit);
    moon.scale.setScalar(unit);
    clouds.forEach((cloud, i) => {
      cloud.userData = { x: roll() * 2, y: 0.55 + roll() * 0.4, speed: 0.4 + roll() * 0.6 };
      cloud.scale.set(unit * (4 + roll() * 3), unit * (2.6 + roll()), 1);
      cloud.renderOrder = 2 + i;
    });
    const drops = Array.from({ length: 500 }, () => [(roll() - 0.5) * (size.width + 8), roll(), (roll() - 0.5) * (size.depth + 8)]);
    rain.userData = { drops, top: size.height + 7 };
    rain.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(drops.length * 6), 3));
    reach = Math.hypot(size.width, size.depth) / 2 + 4;
    Object.assign(beam.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 5 });
    beam.shadow.camera.updateProjectionMatrix();
    lit.set(0, 0, 0);
  }

  // day: part of the day from sunrise to sunset, null at night; night: the same the other way round.
  // Tells whether the light has moved enough to draw shadows again.
  function show({ day, night, clouds: cloudy, rain: raining, phase, at }) {
    const cover = raining ? Math.max(80, cloudy) : cloudy; // it does not rain from a clear sky
    const height = day === null ? -Math.sin(Math.PI * night) : Math.sin(Math.PI * day);
    const light = smooth(-0.12, 0.35, height);
    const dusk = 1 - smooth(0.05, 0.4, Math.abs(height + 0.02));
    const grey = Math.min(1, cover / 100) * 0.55 + (raining ? 0.25 : 0);
    const shade = (i) => mix(mix(COLORS.night[i], COLORS.day[i], light), COLORS.dusk[i], dusk * 0.75)
      .lerp(new THREE.Color(light > 0.5 ? "#9aa7b0" : "#1b2230"), grey * (i ? 0.6 : 0.8));
    host.style.background = `linear-gradient(#${shade(0).getHexString()}, #${shade(1).getHexString()} 75%)`;

    const arc = (share) => inSky(-0.86 * Math.cos(Math.PI * share), 0.1 + 0.72 * Math.sin(Math.PI * share), far);
    sun.visible = day !== null;
    moon.visible = night !== null;
    const share = day ?? night;
    if (day !== null) sun.position.copy(arc(day));
    else moon.position.copy(arc(night));
    sunBall.material.color.copy(mix("#ff8a3c", "#ffe88a", height * 2));
    sunGlow.material.color.copy(mix("#ff6a2a", "#ffd070", height * 2));
    sunGlow.material.opacity = 0.9 - grey * 0.6;
    moonGlow.material.opacity = 0.4 * (1 - grey);
    if (phaseShown !== phase) {
      phaseShown = phase;
      moonFace.material.map?.dispose();
      moonFace.material.map = moonTexture(phase);
      moonFace.material.needsUpdate = true;
    }
    stars.material.opacity = (1 - smooth(-0.35, 0, height)) * (1 - grey);
    stars.visible = stars.material.opacity > 0.01;

    const from = new THREE.Vector3(-Math.cos(Math.PI * share) * 1.1, 0.35 + Math.abs(height) * 1.2, 0.75).normalize();
    beam.color.copy(day === null ? new THREE.Color("#8ea6e6") : mix("#ff9a55", "#fff4dc", height * 1.8));
    beam.intensity = day === null ? 0.35 * Math.abs(height) * (1 - grey) : (0.3 + 2.5 * smooth(0, 0.5, height)) * (1 - grey);
    ambient.intensity = 0.8 + 1 * light * (1 - grey * 0.35);
    ambient.color.copy(mix("#7f93cf", "#ffffff", light));

    const shown = Math.round((Math.min(100, cover) / 100) * clouds.length);
    clouds.forEach((cloud, i) => {
      cloud.visible = i < shown;
      const { x, y, speed } = cloud.userData;
      cloud.position.copy(inSky(((x + (at / 3600000) * 0.12 * speed) % 2.6) - 1.3, y, far * 0.93));
      cloud.material.color.copy(mix("#2a3246", raining ? "#a4adb6" : "#ffffff", light));
      cloud.material.opacity = 0.85;
    });
    rain.visible = raining;
    if (from.distanceTo(lit) < 0.015) return false;
    lit.copy(from);
    beam.position.copy(from).multiplyScalar(reach * 2.4);
    return true;
  }

  function fall(time) {
    const { drops, top } = rain.userData;
    const places = rain.geometry.getAttribute("position");
    drops.forEach(([x, phase, z], i) => {
      const y = top * (1 - ((time * 1.4 + phase) % 1));
      places.setXYZ(2 * i, x, y, z);
      places.setXYZ(2 * i + 1, x + 0.03, y + 0.35, z);
    });
    places.needsUpdate = true;
  }

  return {
    glowing, place, show, fall,
    raining: () => rain.visible,
    dispose() {
      moonFace.material.map?.dispose();
      beam.dispose();
      for (const item of [sun, moon, stars, rain, ...clouds]) item.traverse((node) => { node.geometry?.dispose(); node.material?.dispose(); });
    },
  };
}
