// The house as a small model on an island. Rooms of one floor stand side by side on the same level; when there
// are too many for one row, the next row is behind a corridor. A higher floor is a step up at the back. Behind it the sun and the moon go round. Knows nothing about scripts.
import * as THREE from "./three.module.min.js";
import { OrbitControls } from "./three.orbit.js";

const DEPTH = 4.6; // of a room
const WALL = 2.6;
const STEP = 2.1; // how much higher every next floor stands
const CORRIDOR = 2; // between two rows of one floor, so that walls do not hide what is behind them
const WINDOW = { width: 1.2, bottom: 0.85, height: 1.35 };
const LIGHTS = 8; // real lights at once; the other lamps only glow
const NEEDS = { roller: 1.9, lamp: 1.5, unit: 1.4 }; // metres of a wall
const FEW = 14; // up to here every device keeps its caption
const SKY = { night: ["#070c1c", "#1d2a4a"], dusk: ["#3d4f86", "#f2a071"], day: ["#5ea9e6", "#cfe8f8"] };
const WHITE_LAMP = [100, 84, 45];

const mix = (a, b, share) => new THREE.Color(a).lerp(new THREE.Color(b), Math.min(1, Math.max(0, share)));
const smooth = (from, to, x) => THREE.MathUtils.smoothstep(x, from, to);
const percent = (color) => new THREE.Color().setRGB(color[0] / 100, color[1] / 100, color[2] / 100, THREE.SRGBColorSpace);

// The same "random" numbers every time, so the garden does not change with every edit.
function dice(seed) {
  let state = seed;
  return () => { state = (state * 16807) % 2147483647; return state / 2147483647; };
}

function canvasTexture(size, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  draw(canvas.getContext("2d"), size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const glowTexture = () => canvasTexture(128, (c, size) => {
  const g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,.45)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, size, size);
});

const cloudTexture = () => canvasTexture(256, (c) => {
  for (const [x, y, r] of [[70, 150, 45], [115, 120, 58], [165, 135, 50], [200, 158, 34], [130, 160, 50]]) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "rgba(255,255,255,.95)");
    g.addColorStop(0.6, "rgba(255,255,255,.7)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = g;
    c.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
});

const slatTexture = () => canvasTexture(32, (c, size) => {
  c.fillStyle = "#c9d0d3";
  c.fillRect(0, 0, size, size);
  c.fillStyle = "#7d868b";
  c.fillRect(0, size - 6, size, 6);
});

// phase: 0 new, 0.5 full, 1 new again; seen from the northern hemisphere
const moonTexture = (phase) => canvasTexture(256, (c, size) => {
  const r = size * 0.42;
  c.translate(size / 2, size / 2);
  c.fillStyle = "#39435c";
  c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill();
  const growing = phase < 0.5;
  const edge = Math.cos(phase * 2 * Math.PI) * r; // where the shadow crosses the middle
  c.fillStyle = "#f4f1dc";
  c.beginPath();
  c.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, !growing);
  c.ellipse(0, 0, Math.abs(edge), r, 0, Math.PI / 2, -Math.PI / 2, growing ? edge > 0 : edge < 0);
  c.fill();
  c.globalCompositeOperation = "source-atop";
  c.fillStyle = "rgba(96,98,110,.42)";
  for (const [x, y, s] of [[-30, -35, 22], [25, -10, 30], [-15, 38, 18], [45, 45, 12], [-55, 10, 12]]) {
    c.beginPath(); c.arc(x, y, s, 0, 7); c.fill();
  }
});

export function createHouse(host, { onTouch }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const labels = document.createElement("div");
  labels.className = "house-labels";
  host.replaceChildren(renderer.domElement, labels);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 600);
  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, { enableDamping: true, maxPolarAngle: Math.PI * 0.48, minDistance: 5, maxDistance: 160 });
  // One finger scrolls the page on a phone; two fingers turn and zoom the house.
  if (window.matchMedia("(pointer: coarse)").matches) {
    controls.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
    renderer.domElement.style.touchAction = "pan-y";
  }

  const textures = { glow: glowTexture(), slats: slatTexture(), cloud: cloudTexture() };
  textures.slats.wrapS = textures.slats.wrapT = THREE.RepeatWrapping;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---- sky

  const ambient = new THREE.HemisphereLight("#ffffff", "#8a9a7a", 1);
  const beam = new THREE.DirectionalLight("#ffffff", 1);
  beam.castShadow = true;
  beam.shadow.mapSize.set(2048, 2048);
  beam.shadow.bias = -0.0006;
  beam.shadow.normalBias = 0.04;
  const glowing = (color, size) => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: textures.glow, color, transparent: true,
      depthWrite: false, blending: THREE.AdditiveBlending }));
    sprite.scale.setScalar(size);
    return sprite;
  };
  const sun = new THREE.Group();
  const sunBall = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.MeshBasicMaterial({ color: "#ffe27a" }));
  const sunGlow = glowing("#ffc24d", 7);
  sun.add(sunBall, sunGlow);
  const moon = new THREE.Group();
  const moonFace = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false }));
  moonFace.scale.setScalar(2.2);
  const moonGlow = glowing("#8fa8e8", 5);
  moonGlow.renderOrder = 0;
  moonFace.renderOrder = 1;
  moon.add(moonGlow, moonFace);
  const stars = new THREE.Points(new THREE.BufferGeometry(),
    new THREE.PointsMaterial({ color: "#ffffff", size: 2, sizeAttenuation: false, transparent: true, depthWrite: false }));
  const clouds = Array.from({ length: 10 }, () => new THREE.Sprite(
    new THREE.SpriteMaterial({ map: textures.cloud, transparent: true, depthWrite: false })));
  const rain = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: "#a9c8e8", transparent: true, opacity: 0.55 }));
  const lights = Array.from({ length: LIGHTS }, () => new THREE.PointLight("#ffffff", 0, 7, 1.4));
  scene.add(ambient, beam, beam.target, sun, moon, stars, rain, ...clouds, ...lights);

  let model = new THREE.Group();
  let things = []; // { id, paint, spot, touch, label, lamp }
  let roomLabels = [];
  let hits = [];
  let size = { width: 10, depth: 10, height: 3 };
  let home = null; // the first view: { position, target, camera }
  let moonPhase = null;
  let state = null;
  let dirty = true;
  let lively = false;
  let hovered = null;
  let gone = false;

  // ---- building

  const boxes = new Map();
  const box = (w, h, d) => {
    const key = [w, h, d].map((n) => n.toFixed(3)).join();
    if (!boxes.has(key)) boxes.set(key, new THREE.BoxGeometry(w, h, d));
    return boxes.get(key);
  };
  const paint = (color, extra = {}) => new THREE.MeshLambertMaterial({ color, ...extra });
  function put(parent, geometry, material, x, y, z, shadow = true) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  const shared = {
    pole: new THREE.CylinderGeometry(0.03, 0.03, 1.4, 8), foot: new THREE.CylinderGeometry(0.2, 0.24, 0.06, 20),
    shade: new THREE.CylinderGeometry(0.17, 0.32, 0.36, 20, 1, true), bulb: new THREE.SphereGeometry(0.13, 16, 12),
    globe: new THREE.SphereGeometry(0.24, 20, 14), fan: new THREE.CylinderGeometry(0.27, 0.27, 0.05, 24),
    button: new THREE.CylinderGeometry(0.16, 0.16, 0.12, 20), arrow: new THREE.ConeGeometry(0.17, 0.32, 4),
    trunk: new THREE.CylinderGeometry(0.09, 0.13, 0.7, 7), leaves: new THREE.ConeGeometry(0.7, 1.7, 8),
    flower: new THREE.SphereGeometry(0.07, 6, 5),
  };
  const matte = {
    wall: paint("#f1efe8"), low: paint("#dcd9cf"), base: paint("#a9a59a"), frame: paint("#6b7377"), metal: paint("#555d62"),
    dark: paint("#30363a"), white: paint("#fbfbf9"), trunk: paint("#7a5638"), leaves: paint("#4d8a4a"),
    glass: new THREE.MeshLambertMaterial({ color: "#bfe0f5", transparent: true, opacity: 0.28 }),
    hit: new THREE.MeshBasicMaterial({ visible: false }),
  };
  const lasting = new Set([...Object.values(shared), ...Object.values(matte)]);

  function lampGlow(parent, x, y, z) {
    const glow = glowing("#ffffff", 0.1);
    glow.position.set(x, y, z);
    parent.add(glow);
    return glow;
  }

  // Colour and brightness (0 to 1) of a lamp, or null when it is off.
  function shine(device, now, time) {
    if (now.wave) return { color: new THREE.Color().setHSL((time / 4) % 1, 1, 0.55), power: 1 };
    if (!(now.value > 0)) return null;
    if (device.type === "output") return { color: percent(WHITE_LAMP), power: 1 };
    if (device.type === "dimmer") return { color: percent(WHITE_LAMP), power: now.value / 100 };
    const levels = now.color || [100, 100, 100];
    const top = Math.max(...levels, 1);
    return { color: percent(levels.map((level) => (level * 100) / top)), power: top / 100 };
  }

  const makers = {
    lamp(device, group) {
      const round = device.type === "dimmer";
      put(group, shared.foot, matte.metal, 0, 0.03, 0);
      put(group, shared.pole, matte.metal, 0, 0.73, 0);
      const own = new THREE.MeshBasicMaterial({ color: "#8d9498", side: THREE.DoubleSide });
      const body = put(group, round ? shared.globe : shared.shade, own, 0, 1.55, 0, false);
      if (!round) put(group, shared.bulb, own, 0, 1.46, 0, false);
      const glow = lampGlow(group, 0, 1.5, 0);
      body.receiveShadow = false;
      return { height: 1.95, lamp: new THREE.Vector3(0, 1.75, 0.1), paint: (now, time) => lit(shine(device, now, time), own, glow, 2.6) };
    },
    strip(device, group, width) {
      const own = new THREE.MeshBasicMaterial({ color: "#8d9498" });
      put(group, box(width, 0.09, 0.07), own, 0, 0, 0.06, false);
      const glow = lampGlow(group, 0, 0, 0.12);
      return { height: 0.3, lamp: new THREE.Vector3(0, -0.2, 0.7),
        paint: (now, time) => {
          const light = lit(shine(device, now, time), own, glow, 1.4);
          glow.scale.x = width * 1.5;
          return light;
        } };
    },
    roller(device, group) {
      const { width, height } = WINDOW;
      const top = height / 2;
      put(group, box(width, 0.07, 0.16), matte.frame, 0, top, 0.02);
      put(group, box(width, 0.07, 0.2), matte.frame, 0, -top, 0.03);
      for (const side of [-1, 1]) put(group, box(0.07, height, 0.16), matte.frame, side * (width / 2), 0, 0.02);
      put(group, box(0.04, height, 0.05), matte.frame, 0, 0, 0);
      put(group, box(width, height, 0.02), matte.glass, 0, 0, 0, false);
      put(group, box(width + 0.12, 0.2, 0.22), matte.white, 0, top + 0.1, 0.1);
      const slats = textures.slats.clone();
      const blind = put(group, box(width - 0.08, height, 0.05), paint("#ffffff", { map: slats }), 0, 0, 0.08);
      const arrow = put(group, shared.arrow, new THREE.MeshBasicMaterial({ color: "#e06a10" }), 0, 0, 0.35, false);
      return { height: top + 0.35, paint(now, time) {
        const closed = Math.max(0.03, 1 - now.value / 100);
        blind.scale.y = closed;
        blind.position.y = top - (height * closed) / 2;
        slats.repeat.set(1, 11 * closed);
        arrow.visible = Boolean(now.moving);
        arrow.rotation.x = now.moving < 0 ? Math.PI : 0;
        arrow.position.y = calm ? 0 : Math.sin(time * 6) * 0.08;
        return { lively: Boolean(now.moving) };
      } };
    },
    heating(device, group) {
      const own = paint("#f4f4f2", { emissive: "#000000" });
      for (let i = 0; i < 7; i += 1) put(group, box(0.1, 0.62, 0.14), own, (i - 3) * 0.145, 0.42, 0);
      put(group, box(1.05, 0.05, 0.1), own, 0, 0.16, 0);
      const warm = particles(group, 18, "#ff9a55", 0.09);
      return { height: 1, paint(now, time) {
        const on = now.value > 0;
        own.color.set(on ? "#f0704a" : "#f4f4f2");
        own.emissive.set(on ? "#a02c08" : "#000000");
        warm(on, time, (i, share, at) => at.set((((i * 0.37) % 1) - 0.5) + Math.sin(share * 6 + i) * 0.05, 0.75 + share * 0.9, 0));
        return { lively: on };
      } };
    },
    fan(device, group) {
      const cold = device.type === "climate";
      put(group, box(0.8, cold ? 1.15 : 0.85, 0.42), matte.white, 0, cold ? 0.6 : 0.45, 0);
      const rotor = new THREE.Group();
      rotor.position.set(0, cold ? 0.78 : 0.47, 0.23);
      const back = put(rotor, shared.fan, matte.dark, 0, 0, 0, false);
      back.rotation.x = Math.PI / 2;
      const blade = paint(cold ? "#6fb7e8" : "#a9b82b");
      for (let i = 0; i < 4; i += 1) {
        const wing = put(rotor, box(0.09, 0.23, 0.02), blade, Math.sin(i * 1.5708) * 0.13, Math.cos(i * 1.5708) * 0.13, 0.04, false);
        wing.rotation.z = -i * 1.5708;
      }
      group.add(rotor);
      const air = particles(group, 22, cold ? "#8fd0ff" : "#dfe8c0", 0.07);
      return { height: cold ? 1.45 : 1.1, paint(now, time) {
        const speed = cold ? Number(now.value > 0) * 2 : now.value;
        rotor.rotation.z = -time * speed * 3;
        air(speed > 0, time * (0.5 + speed / 4), (i, share, at) => at.set((((i * 0.37) % 1) - 0.5) * (0.4 + share),
          rotor.position.y + (((i * 0.61) % 1) - 0.5) * 0.4 - share * (cold ? 0.3 : 0), 0.3 + share * 1.3));
        return { lively: speed > 0 };
      } };
    },
    input(device, group) {
      put(group, box(0.42, 0.8, 0.42), matte.metal, 0, 0.4, 0);
      const own = paint("#b3261e", { emissive: "#000000" });
      const button = put(group, shared.button, own, 0, 0.85, 0);
      return { height: 1.2, paint(now) {
        button.position.y = now.value > 0 ? 0.81 : 0.87;
        own.color.set(now.value > 0 ? "#b9d02b" : "#b3261e");
        own.emissive.set(now.value > 0 ? "#6d7d10" : "#000000");
        return {};
      } };
    },
    watering(device, group) {
      put(group, shared.foot, matte.dark, 0, 0.05, 0);
      put(group, box(0.07, 0.3, 0.07), matte.metal, 0, 0.18, 0);
      const roll = dice(device.id.length * 97 + 11);
      const petals = ["#e8574f", "#f0c43c", "#d879c9", "#ffffff"].map((color) => paint(color));
      for (let i = 0; i < 10; i += 1) {
        const angle = roll() * 6.28;
        const far = 0.35 + roll() * 0.65;
        put(group, shared.flower, petals[i % 4], Math.cos(angle) * far, 0.1, Math.sin(angle) * far, false);
      }
      const drops = particles(group, 70, "#5fb4f2", 0.08);
      return { height: 1.2, paint(now, time) {
        const on = now.value > 0;
        drops(on, time, (i, share, at) => {
          const angle = i * 2.4 + time * 0.5;
          at.set(Math.cos(angle) * share * 1.15, 0.32 + 3.2 * share * (1 - share), Math.sin(angle) * share * 1.15);
        });
        return { lively: on };
      } };
    },
  };
  const MAKER = { output: "lamp", dimmer: "lamp", rgb: "strip", roller: "roller", heating: "heating", climate: "fan",
    recuperator: "fan", input: "input", watering: "watering" };

  // Points that move along a path: place(index, share of the way, vector to fill)
  function particles(parent, count, color, dotSize) {
    const geometry = new THREE.BufferGeometry();
    const places = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    geometry.setAttribute("position", places);
    const dots = new THREE.Points(geometry, new THREE.PointsMaterial({ color, size: dotSize, transparent: true, opacity: 0.8 }));
    dots.frustumCulled = false;
    dots.visible = false;
    parent.add(dots);
    const at = new THREE.Vector3();
    return (on, time, place) => {
      dots.visible = on;
      if (!on) return;
      for (let i = 0; i < count; i += 1) {
        place(i, (time * 0.7 + i / count) % 1, at);
        places.setXYZ(i, at.x, at.y, at.z);
      }
      places.needsUpdate = true;
    };
  }

  function lit(light, material, glow, spread) {
    glow.visible = Boolean(light);
    if (!light) {
      material.color.set("#8d9498");
      return {};
    }
    const { color, power } = light;
    material.color.copy(color).lerp(new THREE.Color("#ffffff"), 0.25).multiplyScalar(0.35 + 0.65 * power);
    glow.material.color.copy(color);
    glow.material.opacity = 0.25 + 0.6 * power;
    glow.scale.setScalar(spread * (0.5 + 0.5 * power));
    return light;
  }

  function addThing(device, group, width = 1) {
    model.add(group);
    const made = makers[MAKER[device.type]](device, group, width);
    const area = device.type === "roller" ? [WINDOW.width, WINDOW.height, 0.4]
      : device.type === "rgb" ? [width, 0.35, 0.4] : [0.9, made.height, 0.9];
    const hit = put(group, box(...area), matte.hit, 0, ["roller", "rgb"].includes(device.type) ? 0 : made.height / 2, 0.1, false);
    hit.userData.id = device.id;
    hits.push(hit);
    group.updateMatrixWorld(true);
    const label = document.createElement("div");
    label.className = "device-label";
    const name = document.createElement("b");
    const text = document.createElement("span");
    name.textContent = device.name;
    label.append(name, text);
    label.dataset.device = device.id;
    labels.append(label);
    things.push({
      id: device.id, touch: device.touch, paint: made.paint, label, text,
      spot: group.localToWorld(new THREE.Vector3(0, made.height, 0)),
      lamp: made.lamp ? group.localToWorld(made.lamp.clone()) : null,
    });
  }

  const spread = (count, width, index) => ((index + 0.5) / count - 0.5) * width;

  function buildRoom(room, x, z, floor, width) {
    const back = z - DEPTH / 2;
    const of = (...makersOf) => room.devices.filter((d) => makersOf.includes(MAKER[d.type]));
    const tones = ["#c9a878", "#b9956a", "#d3bc97", "#a98c6c", "#bfb29d"];
    put(model, box(width, 0.12, DEPTH), paint(tones[room.index % tones.length]), x, floor - 0.06, z, false);

    // the back wall is built around its windows
    const windows = of("roller");
    const middle = WINDOW.bottom + WINDOW.height / 2;
    const above = WINDOW.bottom + WINDOW.height;
    if (windows.length) {
      put(model, box(width, WINDOW.bottom, 0.14), matte.wall, x, floor + WINDOW.bottom / 2, back);
      put(model, box(width, WALL - above, 0.14), matte.wall, x, floor + (WALL + above) / 2, back);
      let from = -width / 2;
      windows.forEach((device, i) => {
        const centre = spread(windows.length, width, i);
        const to = centre - WINDOW.width / 2;
        put(model, box(to - from, WINDOW.height, 0.14), matte.wall, x + (from + to) / 2, floor + middle, back);
        from = centre + WINDOW.width / 2;
        const group = new THREE.Group();
        group.position.set(x + centre, floor + middle, back);
        addThing(device, group);
      });
      put(model, box(width / 2 - from, WINDOW.height, 0.14), matte.wall, x + (from + width / 2) / 2, floor + middle, back);
    } else put(model, box(width, WALL, 0.14), matte.wall, x, floor + WALL / 2, back);
    for (const side of [-1, 1]) put(model, box(0.1, 0.5, DEPTH), matte.low, x + side * (width / 2), floor + 0.25, z);

    const strips = of("strip");
    strips.forEach((device, i) => {
      const group = new THREE.Group();
      const share = (width - 0.3) / strips.length;
      group.position.set(x + spread(strips.length, width - 0.3, i), floor + WALL - 0.09, back + 0.07);
      addThing(device, group, share * 0.9);
    });
    const units = of("heating", "fan", "input");
    units.forEach((device, i) => {
      const group = new THREE.Group();
      group.position.set(x + spread(units.length, width - 0.4, i), floor, back + 0.6);
      addThing(device, group);
    });
    const lamps = of("lamp");
    const inRow = Math.ceil(lamps.length / 2);
    lamps.forEach((device, i) => {
      const row = Math.floor(i / inRow);
      const group = new THREE.Group();
      group.position.set(x + spread(row ? lamps.length - inRow : inRow, width - 0.4, i % inRow), floor, z + (row ? 1.6 : 0.1));
      addThing(device, group);
    });

    const label = document.createElement("div");
    label.className = "room-label";
    label.textContent = room.label;
    labels.append(label);
    roomLabels.push({ label, spot: new THREE.Vector3(x - width / 2 + 0.2, floor + 0.1, z + DEPTH / 2) });
  }

  function clear() {
    scene.remove(model);
    model.traverse((node) => {
      if (node.geometry && !lasting.has(node.geometry)) node.geometry.dispose();
      if (node.material && !lasting.has(node.material)) {
        if (node.material.map && node.material.map !== textures.glow) node.material.map.dispose();
        node.material.dispose();
      }
    });
    boxes.clear();
    labels.replaceChildren();
    model = new THREE.Group();
    things = [];
    roomLabels = [];
    hits = [];
    hovered = null;
  }

  // rooms: [{ label, level, devices: [{ id, type, name, touch }] }]
  function build(rooms) {
    clear();
    const garden = rooms.flatMap((room) => room.devices.filter((d) => d.type === "watering"));
    const inside = rooms.map((room, index) => ({ ...room, index, devices: room.devices.filter((d) => d.type !== "watering") }))
      .filter((room) => room.devices.length);
    for (const room of inside) {
      const count = (...names) => room.devices.filter((d) => names.includes(MAKER[d.type])).length;
      room.width = Math.max(3.6, count("roller") * NEEDS.roller, Math.ceil(count("lamp") / 2) * NEEDS.lamp + 0.4,
        count("heating", "fan", "input") * NEEDS.unit + 0.4);
    }
    const total = inside.reduce((sum, room) => sum + room.width, 0);
    const aspect = Math.max(0.6, Math.min(2.2, camera.aspect));
    const longest = Math.max(22 * aspect, ...inside.map((room) => room.width), Math.sqrt(total * DEPTH * aspect * 1.3));
    const rows = []; // the lowest floor first, it stands in front
    for (const level of [...new Set(inside.map((room) => room.level))].sort((a, b) => a - b)) {
      const rooms = inside.filter((room) => room.level === level);
      const sum = rooms.reduce((all, room) => all + room.width, 0);
      const share = sum / Math.ceil(sum / longest); // rows of a similar length
      let row = null;
      for (const room of rooms) {
        if (!row || row.width + room.width / 2 > share * 1.05) {
          row = { level, width: 0, rooms: [], behind: Boolean(row) };
          rows.push(row);
        }
        row.rooms.push(room);
        row.width += room.width;
      }
    }
    const width = Math.max(4, ...rows.map((row) => row.width), garden.length * 2.6);
    const front = garden.length ? 3 : 0;
    const steps = new Set(rows.map((row) => row.level)).size;
    const depth = Math.max(1, rows.length) * DEPTH + rows.filter((row) => row.behind).length * CORRIDOR + front;
    size = { width, depth, height: Math.max(0, steps - 1) * STEP + WALL, steep: rows.some((row) => row.behind) };
    let step = -1;
    let edge = depth / 2 - front; // where the next row starts

    for (const row of rows) {
      if (!row.behind) step += 1;
      const floor = step * STEP + 0.12;
      const deep = DEPTH + (row.behind ? CORRIDOR : 0);
      if (step) put(model, box(width + 0.1, step * STEP, deep), matte.base, 0, (step * STEP) / 2 - 0.02, edge - deep / 2);
      if (row.behind) put(model, box(width, 0.12, CORRIDOR), matte.low, 0, floor - 0.06, edge - CORRIDOR / 2, false);
      const z = edge - deep + DEPTH / 2;
      edge -= deep;
      const stretch = width / row.width;
      let x = -width / 2;
      for (const room of row.rooms) {
        const own = room.width * stretch;
        buildRoom(room, x + own / 2, z, floor, own);
        x += own;
      }
    }
    garden.forEach((device, i) => {
      const group = new THREE.Group();
      group.position.set(spread(garden.length, width, i), 0, depth / 2 - 1.4);
      addThing(device, group);
    });
    buildIsland(front);
    scene.add(model);
    placeCamera();
    placeSky();
    if (state) show(state);
    dirty = true;
  }

  function buildIsland() {
    const across = size.width / 2 + 3.2;
    const along = size.depth / 2 + 3.2;
    const ground = put(model, new THREE.CylinderGeometry(1.12, 1.02, 0.5, 64), paint("#7fae62"), 0, -0.27, 0, false);
    ground.scale.set(across, 1, along);
    const soil = put(model, new THREE.CylinderGeometry(1.02, 0.6, 1.8, 64), paint("#8a6a4c"), 0, -1.42, 0, false);
    soil.scale.set(across, 1, along);
    const roll = dice(4711);
    for (let i = 0; i < 16; i += 1) {
      const angle = Math.PI * (0.92 + 1.16 * ((i + roll() * 0.6) / 16)); // beside and behind, never in front
      const x = Math.cos(angle) * across * 0.98;
      const z = Math.sin(angle) * along * 0.98;
      if (Math.abs(x) < size.width / 2 + 0.8 && Math.abs(z) < size.depth / 2 + 0.8) continue;
      const big = 0.8 + roll() * 0.8;
      put(model, shared.trunk, matte.trunk, x, 0.3 * big, z).scale.setScalar(big);
      put(model, shared.leaves, matte.leaves, x, 1.35 * big, z).scale.setScalar(big);
    }
  }

  // Goes back until the house fits in the lower part of the picture; the sky needs the rest.
  function placeCamera() {
    const { width, depth, height } = size;
    const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((z) => [
      new THREE.Vector3((x * (width + 1)) / 2, 0, (z * (depth + 1)) / 2),
      new THREE.Vector3((x * (width + 1)) / 2, z < 0 ? height : WALL, (z * (depth + 1)) / 2)]));
    const direction = new THREE.Vector3(0.1, size.steep ? 0.95 : 0.5, 1).normalize();
    for (let distance = 6; distance < 400; distance *= 1.04) {
      controls.target.set(0, height * 0.35 + distance * 0.1, 0);
      camera.position.copy(controls.target).addScaledVector(direction, distance);
      camera.lookAt(controls.target);
      camera.updateMatrixWorld(true);
      if (corners.every((corner) => {
        const p = corner.clone().project(camera);
        return Math.abs(p.x) < 0.94 && p.y > -0.93 && p.y < 0.45;
      })) break;
    }
    camera.far = camera.position.length() * 8;
    camera.updateProjectionMatrix();
    controls.maxDistance = camera.position.distanceTo(controls.target) * 1.8;
    controls.update();
    home = camera.clone();
  }

  // A place in the first picture (from -1 to 1 both ways), this far behind the house.
  function inSky(x, y, distance) {
    const direction = new THREE.Vector3(x, y, 0.5).unproject(home).sub(home.position).normalize();
    return home.position.clone().addScaledVector(direction, distance);
  }

  function placeSky() {
    const far = home.position.length() + Math.max(size.width, size.depth) * 1.1 + 6;
    size.far = far;
    const roll = dice(99);
    const places = [];
    for (let i = 0; i < 700; i += 1) {
      const angle = roll() * 6.283;
      const up = roll() * 1.15 - 0.25;
      const flatPart = Math.sqrt(Math.max(0, 1 - up * up));
      places.push(Math.cos(angle) * flatPart * far * 2, up * far * 2, Math.sin(angle) * flatPart * far * 2);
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
    const drops = [];
    for (let i = 0; i < 500; i += 1) {
      drops.push([(roll() - 0.5) * (size.width + 8), roll(), (roll() - 0.5) * (size.depth + 8)]);
    }
    rain.userData = { drops, top: size.height + 7 };
    rain.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(drops.length * 6), 3));
    rain.frustumCulled = false;
    const reach = Math.hypot(size.width, size.depth) / 2 + 4;
    Object.assign(beam.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 5 });
    beam.shadow.camera.updateProjectionMatrix();
    size.reach = reach;
  }

  // ---- the moment that is shown

  // day: part of the day from sunrise to sunset, null at night; night: the same the other way round
  function paintSky({ day, night, clouds: cloudy, rain: raining, phase, at }) {
    const cover = raining ? Math.max(80, cloudy) : cloudy; // it does not rain from a clear sky
    const height = day === null ? -Math.sin(Math.PI * night) : Math.sin(Math.PI * day);
    const light = smooth(-0.12, 0.35, height);
    const dusk = 1 - smooth(0.05, 0.4, Math.abs(height + 0.02));
    const grey = Math.min(1, cover / 100) * 0.55 + (raining ? 0.25 : 0);
    const shade = (i) => mix(mix(SKY.night[i], SKY.day[i], light), SKY.dusk[i], dusk * 0.75)
      .lerp(new THREE.Color(light > 0.5 ? "#9aa7b0" : "#1b2230"), grey * (i ? 0.6 : 0.8));
    host.style.background = `linear-gradient(#${shade(0).getHexString()}, #${shade(1).getHexString()} 75%)`;

    const arc = (share) => inSky(-0.86 * Math.cos(Math.PI * share), 0.1 + 0.72 * Math.sin(Math.PI * share), size.far);
    sun.visible = day !== null;
    moon.visible = night !== null;
    const share = day ?? night;
    if (day !== null) sun.position.copy(arc(day));
    else moon.position.copy(arc(night));
    sunBall.material.color.copy(mix("#ff8a3c", "#ffe88a", height * 2));
    sunGlow.material.color.copy(mix("#ff6a2a", "#ffd070", height * 2));
    sunGlow.material.opacity = 0.9 - grey * 0.6;
    moonGlow.material.opacity = 0.4 * (1 - grey);
    if (moonPhase !== phase) {
      moonPhase = phase;
      moonFace.material.map?.dispose();
      moonFace.material.map = moonTexture(phase);
      moonFace.material.needsUpdate = true;
    }
    stars.material.opacity = (1 - smooth(-0.35, 0, height)) * (1 - grey);
    stars.visible = stars.material.opacity > 0.01;

    beam.position.set(-Math.cos(Math.PI * share) * 1.1, 0.35 + Math.abs(height) * 1.2, 0.75).normalize().multiplyScalar(size.reach * 2.4);
    beam.color.copy(day === null ? new THREE.Color("#8ea6e6") : mix("#ff9a55", "#fff4dc", height * 1.8));
    beam.intensity = day === null ? 0.35 * Math.abs(height) * (1 - grey) : (0.3 + 2.3 * smooth(0, 0.5, height)) * (1 - grey);
    ambient.intensity = 0.42 + 1.25 * light * (1 - grey * 0.35);
    ambient.color.copy(mix("#7f93cf", "#ffffff", light));

    const shown = Math.round((Math.min(100, cover) / 100) * clouds.length);
    clouds.forEach((cloud, i) => {
      cloud.visible = i < shown;
      const { x, y, speed } = cloud.userData;
      cloud.position.copy(inSky(((x + (at / 3600000) * 0.12 * speed) % 2.6) - 1.3, y, size.far * 0.93));
      cloud.material.color.copy(mix("#2a3246", raining ? "#a4adb6" : "#ffffff", light));
      cloud.material.opacity = 0.85;
    });
    rain.visible = raining;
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

  function paintThings(time) {
    lively = rain.visible;
    const shining = [];
    for (const thing of things) {
      const now = state.devices.get(thing.id);
      if (!now) continue;
      const { power, color, lively: moves } = thing.paint(now, time);
      if (power && thing.lamp) shining.push({ power, color, place: thing.lamp });
      lively ||= Boolean(moves || now.wave);
    }
    shining.sort((a, b) => b.power - a.power);
    lights.forEach((light, i) => {
      const lamp = shining[i];
      light.intensity = lamp ? 7 * lamp.power : 0;
      if (!lamp) return;
      light.color.copy(lamp.color);
      light.position.copy(lamp.place);
    });
    if (rain.visible) fall(time);
  }

  function show(next) {
    state = next;
    if (!home) return;
    paintSky(next.sky);
    for (const thing of things) thing.text.textContent = next.devices.get(thing.id)?.text ?? "";
    dirty = true;
  }

  // Labels that would cover each other move up, the ones in front first.
  function paintLabels() {
    const { clientWidth: width, clientHeight: height } = host;
    const all = things.length <= FEW && width > 640;
    const taken = [];
    const visible = [];
    const locate = (label, spot, shown, above) => {
      const p = spot.clone().project(camera);
      label.hidden = !shown || p.z > 1 || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05;
      if (!label.hidden) visible.push({ label, above, x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height });
    };
    for (const { label, spot } of roomLabels) locate(label, spot, true, false);
    for (const { id, label, spot } of things) {
      label.classList.toggle("near", id === hovered);
      locate(label, spot, all || id === hovered, true);
    }
    for (const entry of visible) { // all measured before any is moved
      entry.w = entry.label.offsetWidth;
      entry.h = entry.label.offsetHeight;
    }
    visible.sort((a, b) => a.above - b.above || b.y - a.y);
    for (const { label, above, x, y, w, h } of visible) {
      const left = Math.max(2, Math.min(width - w - 2, above ? x - w / 2 : x));
      let top = above ? y - h : y;
      for (let tries = 0; tries < 8 && above; tries += 1) {
        const other = taken.find((t) => left < t.left + t.w + 2 && t.left < left + w + 2 && top < t.top + t.h + 2 && t.top < top + h + 2);
        if (!other) break;
        top = other.top - h - 3;
      }
      taken.push({ left, top, w, h });
      label.style.transform = `translate(${left}px, ${top}px)`;
    }
  }

  // ---- the user

  const ray = new THREE.Raycaster();
  function under(event) {
    const area = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((event.clientX - area.left) / area.width) * 2 - 1,
      1 - ((event.clientY - area.top) / area.height) * 2), camera);
    const hit = ray.intersectObjects(hits)[0];
    return hit ? things.find((thing) => thing.id === hit.object.userData.id) : null;
  }
  let pressed = null;
  const surface = renderer.domElement;
  surface.addEventListener("pointerdown", (event) => { pressed = { x: event.clientX, y: event.clientY }; });
  surface.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch" || event.buttons) return;
    const thing = under(event);
    if ((thing?.id ?? null) !== hovered) {
      hovered = thing?.id ?? null;
      surface.style.cursor = thing?.touch ? "pointer" : "";
      dirty = true;
    }
  });
  surface.addEventListener("pointerup", (event) => {
    if (!pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 6) return;
    const thing = under(event);
    hovered = thing?.id ?? null;
    dirty = true;
    if (thing?.touch) onTouch(thing.id);
  });
  controls.addEventListener("change", () => { dirty = true; });

  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    renderer.setSize(width, height);
    const before = camera.aspect;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (home && Math.abs(before - camera.aspect) > 0.05) {
      placeCamera();
      placeSky();
      if (state) paintSky(state.sky);
    }
    dirty = true;
  }
  const watcher = new ResizeObserver(resize);
  watcher.observe(host);
  resize();

  function dispose() {
    if (gone) return;
    gone = true;
    watcher.disconnect();
    controls.dispose();
    clear();
    for (const item of [...lasting, ...Object.values(textures)]) item.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }

  function frame(milliseconds) {
    if (gone) return;
    if (!host.isConnected) return dispose();
    requestAnimationFrame(frame);
    controls.update();
    if (!state || !(dirty || (lively && !calm))) return;
    dirty = false;
    paintThings(calm ? 0 : milliseconds / 1000);
    renderer.render(scene, camera);
    paintLabels();
  }
  requestAnimationFrame(frame);

  return { build, show, dispose, reset() { placeCamera(); dirty = true; } };
}
