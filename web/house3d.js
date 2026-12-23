// The house as a small game: a model on an island that can be turned, touched and arranged.
// house-plan.js says where things stand, house-assets.js what they look like, house-sky.js makes the day and the night.
// Knows nothing about scripts.
import { tr } from "./i18n.js";
import * as THREE from "./three.module.min.js";
import { OrbitControls } from "./three.orbit.js";
import { createAssets, dice } from "./house-assets.js";
import { SPOT, WINDOW, arrange, moveInGarden, moveItem, moveRoom, newItem, newRoom, resizeRoom } from "./house-plan.js";
import { createSky } from "./house-sky.js";

const WALL = 2.6;
const FLOOR = 0.12; // thickness
const LOW = 0.15; // what is left of the walls when they are hidden
const LIGHTS = 6; // real lights at once; the other lamps only glow
const FEW = 14; // up to here every device keeps its caption
const NEWS = 2500; // milliseconds for which a change is captioned in a larger house
const WHITE_LAMP = [100, 84, 45];
const OFF = new THREE.Color("#8d9498");

const percent = (color) => new THREE.Color().setRGB(color[0] / 100, color[1] / 100, color[2] / 100, THREE.SRGBColorSpace);

// onTouch(id): a device was clicked. onArrange({ rooms, items }): something was moved by hand.
// onSelect({ room, item }) or onSelect(null): what was picked for changing, a room (with its measures) or an item in it.
// onPlace({ room, level, x, z, rooms }): a new thing was put down; room is a key, null for a new room.
export function createHouse(host, { onTouch, onArrange = () => {}, onPlace = () => {}, onSelect = () => {} }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  let sharpness = Math.min(2, window.devicePixelRatio || 1);
  renderer.setPixelRatio(sharpness);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // drawn again only when the sun or something in the house has moved
  const labels = document.createElement("div");
  labels.className = "house-labels";
  host.replaceChildren(renderer.domElement, labels);
  const surface = renderer.domElement;
  const listening = new AbortController();

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 600);
  const controls = new OrbitControls(camera, surface);
  Object.assign(controls, { enableDamping: true, screenSpacePanning: false, // the right button moves over the ground
     maxPolarAngle: Math.PI * 0.48, minDistance: 5 });
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const assets = createAssets();
  const { materials, textures } = assets;
  const sky = createSky(scene, host, textures);
  const lights = Array.from({ length: LIGHTS }, () => new THREE.PointLight("#ffffff", 0, 7, 1.4));
  scene.add(...lights);

  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)),
    new THREE.LineBasicMaterial({ color: "#ffffff", depthTest: false }));
  outline.visible = false;
  outline.renderOrder = 50;
  const chosen = outline.clone(); // around what is being changed
  chosen.material = outline.material.clone();
  chosen.material.color.set("#ffffff");
  scene.add(chosen);
  const grid = new THREE.LineSegments(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.3, depthWrite: false }));
  grid.position.y = 0.015;
  grid.visible = false;
  scene.add(outline, grid);

  let root = new THREE.Group();
  let plan = null;
  let things = []; // devices that are shown: { id, group, paint, label, … }
  let roomLabels = [];
  let hits = []; // invisible boxes that stand for things under the pointer
  let owned = []; // made for this house only, to be thrown away with it
  let size = { width: 10, depth: 10, height: 3 };
  let home = null; // the camera of the first view
  let state = null;
  let dirty = true;
  let shadows = true;
  let lively = false;
  let hovered = null;
  let editing = false;
  let drag = null;
  let selected = null; // the key of a room or of a piece of furniture
  let walls = true;
  const steering = new Set(); // where the user is moving the view to
  let armed = null; // a new thing that waits for its place: { type } or { room: true }
  let flight = null; // the camera on its way
  let gone = false;

  // ---- building

  const own = (item) => { owned.push(item); return item; };
  function put(parent, geometry, material, x = 0, y = 0, z = 0, shadow = true) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }
  function hit(parent, w, h, d, x, y, z, data) {
    const mesh = new THREE.Mesh(unit, materials.solid);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    mesh.visible = false; // the ray still finds it
    mesh.userData = data;
    parent.add(mesh);
    hits.push(mesh);
  }
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const metric = (w, h, d) => { // a box with a texture in metres
    const shape = assets.mould().box(w, h, d, "#ffffff", 0, 0, 0).done();
    return own(shape);
  };
  const glowAt = (parent, x, y, z) => {
    const sprite = sky.glowing("#ffffff", 0.1);
    own(sprite.material);
    sprite.position.set(x, y, z);
    parent.add(sprite);
    return sprite;
  };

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

  function lit(light, material, glow, spread) {
    glow.visible = Boolean(light);
    if (!light) {
      material.color.copy(OFF);
      return {};
    }
    const { color, power } = light;
    material.color.copy(color).lerp(new THREE.Color("#ffffff"), 0.25).multiplyScalar(0.35 + 0.65 * power);
    glow.material.color.copy(color);
    glow.material.opacity = 0.25 + 0.6 * power;
    glow.scale.setScalar(spread * (0.5 + 0.5 * power));
    return light;
  }

  // Points that move along a path: place(index, share of the way, vector to fill)
  function particles(parent, count, color, dotSize) {
    const geometry = own(new THREE.BufferGeometry());
    const places = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    geometry.setAttribute("position", places);
    const dots = new THREE.Points(geometry, own(new THREE.PointsMaterial({ color, size: dotSize, transparent: true, opacity: 0.8 })));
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

  const makers = {
    lamp(device, group) {
      put(group, assets.shape("lampStand"), materials.solid);
      const color = own(new THREE.MeshBasicMaterial({ color: OFF }));
      put(group, assets.shape(device.type === "dimmer" ? "globe" : "shade"), color, 0, 0, 0, false);
      const glow = glowAt(group, 0, 1.5, 0);
      return { height: 1.95, lamp: [0, 1.75, 0.1], paint: (now, time) => lit(shine(device, now, time), color, glow, 2.6) };
    },
    strip(device, group, { width }) {
      const color = own(new THREE.MeshBasicMaterial({ color: OFF }));
      if (!group.userData.indoors) put(group, assets.shape("board"), materials.wall, 0, 0, -0.06);
      put(group, unit, color, 0, WALL - 0.09, 0.06, false).scale.set(width, 0.09, 0.07);
      const glow = glowAt(group, 0, WALL - 0.09, 0.12);
      return { height: WALL + 0.2, from: WALL - 0.3, lamp: [0, WALL - 0.3, 0.7], paint(now, time) {
        const light = lit(shine(device, now, time), color, glow, 1.4);
        glow.scale.x = width * 1.5;
        return light;
      } };
    },
    window(device, group) {
      const inside = new THREE.Group();
      inside.position.y = WINDOW.bottom + WINDOW.height / 2;
      group.add(inside);
      const top = WINDOW.height / 2;
      if (!group.userData.indoors) put(group, assets.shape("board"), materials.wall, 0, 0, -0.12);
      put(inside, assets.shape("windowFrame"), materials.solid);
      put(inside, assets.shape("glass"), materials.glass, 0, 0, 0, false);
      const slats = own(textures.slats.clone());
      const blind = put(inside, assets.shape("blind"), own(new THREE.MeshLambertMaterial({ map: slats })), 0, 0, 0.08);
      const arrow = put(inside, assets.shape("arrow"), materials.arrow, 0, 0, 0.35, false);
      let before = null;
      return { height: WINDOW.bottom + WINDOW.height + 0.35, from: WINDOW.bottom, paint(now, time) {
        const closed = Math.max(0.03, 1 - now.value / 100);
        if (before === null || Math.abs(closed - before) > 0.03 || (closed !== before && !now.moving)) {
          before = closed;
          shadows = true;
        }
        blind.scale.y = closed;
        blind.position.y = top - (WINDOW.height * closed) / 2;
        slats.repeat.set(1, 11 * closed);
        arrow.visible = Boolean(now.moving);
        arrow.rotation.x = now.moving < 0 ? Math.PI : 0;
        arrow.position.y = calm ? 0 : Math.sin(time * 6) * 0.08;
        return { lively: Boolean(now.moving) };
      } };
    },
    heating(device, group) {
      const color = own(new THREE.MeshLambertMaterial({ color: "#f4f4f2" }));
      put(group, assets.shape("radiator"), color);
      const warm = particles(group, 18, "#ff9a55", 0.09);
      return { height: 1, paint(now, time) {
        const on = now.value > 0;
        color.color.set(on ? "#f0704a" : "#f4f4f2");
        color.emissive.set(on ? "#a02c08" : "#000000");
        warm(on, time, (i, share, at) => at.set((((i * 0.37) % 1) - 0.5) + Math.sin(share * 6 + i) * 0.05, 0.75 + share * 0.9, 0));
        return { lively: on };
      } };
    },
    fan(device, group) {
      const cold = device.type === "climate";
      put(group, assets.shape(cold ? "climate" : "recuperator"), materials.solid);
      const rotor = put(group, assets.shape(cold ? "coldRotor" : "airRotor"), materials.solid, 0, cold ? 0.78 : 0.47, 0.23, false);
      const air = particles(group, 22, cold ? "#8fd0ff" : "#dfe8c0", 0.07);
      return { height: cold ? 1.3 : 1.45, paint(now, time) {
        const speed = cold ? Number(now.value > 0) * 2 : now.value;
        rotor.rotation.z = -time * speed * 3;
        air(speed > 0, time * (0.5 + speed / 4), (i, share, at) => at.set((((i * 0.37) % 1) - 0.5) * (0.4 + share),
          rotor.position.y + (((i * 0.61) % 1) - 0.5) * 0.4 - share * (cold ? 0.3 : 0), 0.3 + share * 1.3));
        return { lively: speed > 0 };
      } };
    },
    input(device, group) {
      put(group, assets.shape("post"), materials.solid);
      const color = own(new THREE.MeshLambertMaterial({ color: "#b3261e" }));
      const button = put(group, assets.shape("button"), color, 0, 0.87, 0);
      return { height: 1.2, paint(now) {
        button.position.y = now.value > 0 ? 0.81 : 0.87;
        color.color.set(now.value > 0 ? "#b9d02b" : "#b3261e");
        color.emissive.set(now.value > 0 ? "#6d7d10" : "#000000");
        return {};
      } };
    },
    garden(device, group) {
      put(group, assets.shape("sprinkler"), materials.solid);
      const drops = particles(group, 90, "#9fdcff", 0.17);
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
  const makerOf = (type) => ({ heating: "heating", climate: "fan", recuperator: "fan", input: "input" }[type] || SPOT[type]);

  function caption(name, id) {
    const label = document.createElement("div");
    label.className = "device-label";
    const title = document.createElement("b");
    const text = document.createElement("span");
    title.textContent = name;
    label.append(title, text);
    label.dataset.device = id;
    labels.append(label);
    return { label, text };
  }

  function buildItem(parent, item, room) {
    const { device } = item;
    if (device?.hidden) return;
    const group = new THREE.Group();
    group.position.set(item.x, 0, item.z);
    group.userData.indoors = Boolean(room);
    parent.add(group);
    const target = { item, room, group };
    if (!device) {
      put(group, assets.shape(item.kind), materials.solid).rotation.y = (item.turn * Math.PI) / 2;
      hit(group, item.width, 0.9, item.depth, 0, 0.45, 0, target);
      return;
    }
    const made = makers[makerOf(device.type)](device, group, item);
    const from = made.from ?? 0;
    hit(group, item.spot === "garden" ? 0.9 : item.width, made.height - from, 0.7, 0, (made.height + from) / 2, 0.1, target);
    const thing = { id: device.id, touch: device.touch, group, ...made, ...caption(device.name, device.id), item, news: 0, pop: 0 };
    target.thing = thing;
    things.push(thing);
  }

  function buildRoom(parent, room, floor) {
    const group = new THREE.Group();
    group.position.set(room.x, 0, room.z);
    parent.add(group);
    const { width, depth } = room;
    const back = -depth / 2;
    const paint = assets.wall(room.look.wall);
    put(group, metric(width, FLOOR, depth), assets.floor(room.look.floor), 0, -FLOOR / 2, 0, false);
    const shade = put(group, flat, materials.corners, 0, 0.006, 0, false);
    shade.scale.set(width, 1, depth);

    // the back wall is built around its windows
    const shape = assets.mould();
    const bricks = (w, h, x, y) => { if (w > 0.01) shape.box(w, h, 0.14, paint, x, y, back); };
    const windows = room.items.filter((item) => item.spot === "window" && !item.device.hidden).sort((a, b) => a.x - b.x);
    const above = WINDOW.bottom + WINDOW.height;
    if (!walls) bricks(width, LOW, 0, LOW / 2);
    else if (windows.length) {
      bricks(width, WINDOW.bottom, 0, WINDOW.bottom / 2);
      bricks(width, WALL - above, 0, (WALL + above) / 2);
      let from = -width / 2;
      for (const { x } of windows) {
        bricks(x - WINDOW.width / 2 - from, WINDOW.height, (from + x - WINDOW.width / 2) / 2, WINDOW.bottom + WINDOW.height / 2);
        from = x + WINDOW.width / 2;
      }
      bricks(width / 2 - from, WINDOW.height, (from + width / 2) / 2, WINDOW.bottom + WINDOW.height / 2);
    } else bricks(width, WALL, 0, WALL / 2);
    shape.box(width + 0.04, 0.06, 0.2, "#8c8577", 0, (walls ? WALL : LOW) + 0.03, back).box(width, 0.1, 0.04, "#cfc8b8", 0, 0.05, back + 0.09);
    for (const side of [-1, 1]) {
      const high = walls ? 0.5 : LOW;
      shape.box(0.1, high, depth, paint, (side * width) / 2, high / 2, 0).box(0.14, 0.05, depth, "#8c8577", (side * width) / 2, high + 0.02, 0);
    }
    put(group, own(shape.done()), materials.wall);

    hit(group, width, FLOOR, depth, 0, -FLOOR / 2, 0, { room, floor, group });
    for (const item of room.items) buildItem(group, item, room);
    const label = document.createElement("div");
    label.className = "room-label";
    label.textContent = room.label;
    labels.append(label);
    roomLabels.push({ label, group, room, floor, spot: [-width / 2 + 0.2, 0.1, depth / 2] });
  }
  const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

  function buildIsland() {
    const across = size.width / 2 + 4;
    const along = size.depth / 2 + 4;
    const top = own(new THREE.CircleGeometry(1.1, 56).rotateX(-Math.PI / 2));
    const uv = top.attributes.uv;
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) * across * 2.2, uv.getY(i) * along * 2.2);
    put(scenery, top, materials.grass, 0, -0.01, 0, false).scale.set(across, 1, along);
    const turf = put(scenery, own(new THREE.CylinderGeometry(1.1, 1.04, 0.4, 56, 1, true)), own(new THREE.MeshLambertMaterial({ color: "#6f9a52" })), 0, -0.21, 0, false);
    const soil = put(scenery, own(new THREE.CylinderGeometry(1.04, 0.6, 1.8, 56)), materials.soil, 0, -1.3, 0, false);
    turf.scale.set(across, 1, along);
    soil.scale.set(across, 1, along);

    // plants: one drawing for all of a kind
    const roll = dice(4711);
    const spots = { tree: [], bush: [], stone: [], tuft: [] };
    const free = (x, z, room) => Math.abs(x) > size.width / 2 + room || Math.abs(z) > size.depth / 2 + room;
    for (let i = 0; i < 18; i += 1) {
      const angle = Math.PI * (0.92 + 1.16 * ((i + roll() * 0.6) / 18)); // beside and behind, never in front
      const far = 0.9 + roll() * 0.12;
      const [x, z] = [Math.cos(angle) * across * far, Math.sin(angle) * along * far];
      if (free(x, z, 0.9)) spots.tree.push([x, z, 0.8 + roll() * 0.7]);
    }
    for (const [kind, count, room] of [["bush", 14, 0.7], ["stone", 9, 0.6], ["tuft", 160, 0.2]]) {
      for (let i = 0; i < count; i += 1) {
        const angle = roll() * 6.283;
        const far = Math.sqrt(roll()) * 1.03;
        const [x, z] = [Math.cos(angle) * across * far, Math.sin(angle) * along * far];
        if (free(x, z, room) && (kind !== "bush" || z < size.depth / 2)) spots[kind].push([x, z, 0.7 + roll() * 0.6]);
      }
    }
    const turn = new THREE.Object3D();
    for (const [kind, places] of Object.entries(spots)) {
      if (!places.length) continue;
      const many = own(new THREE.InstancedMesh(assets.shape(kind), materials.solid, places.length));
      places.forEach(([x, z, scale], i) => {
        turn.position.set(x, 0, z);
        turn.rotation.y = i * 2.4;
        turn.scale.setScalar(scale);
        turn.updateMatrix();
        many.setMatrixAt(i, turn.matrix);
      });
      many.castShadow = kind !== "tuft";
      many.receiveShadow = true;
      scenery.add(many);
    }
  }
  let scenery = new THREE.Group();

  // Every metre of the island, on the same lines to which rooms snap.
  function drawGrid() {
    const across = (size.width / 2 + 4) * 1.09;
    const along = (size.depth / 2 + 4) * 1.09;
    const lines = [];
    for (let x = Math.ceil(-across - root.position.x) + root.position.x; x < across; x += 1) {
      const end = along * Math.sqrt(Math.max(0, 1 - (x / across) ** 2));
      lines.push(x, 0, -end, x, 0, end);
    }
    for (let z = Math.ceil(-along - root.position.z) + root.position.z; z < along; z += 1) {
      const end = across * Math.sqrt(Math.max(0, 1 - (z / along) ** 2));
      lines.push(-end, 0, z, end, 0, z);
    }
    grid.geometry.dispose();
    grid.geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
  }

  function clear() {
    scene.remove(root, scenery);
    for (const item of owned) item.dispose();
    owned = [];
    labels.replaceChildren();
    root = new THREE.Group();
    scenery = new THREE.Group();
    things = [];
    roomLabels = [];
    hits = [];
    hovered = drag = null;
    outline.visible = false;
  }

  // rooms: [{ key, label, level, devices: [{ id, type, name, touch, hidden }] }]
  // still: the camera does not move, because the user is just arranging things
  function build(rooms, layout = {}, still = false) {
    const anchor = () => new THREE.Vector3(root.position.x, 0, root.position.z + (plan?.floors[0].z ?? 0));
    const before = anchor(); // rooms that were not moved stay where they were in the picture
    clear();
    plan = arrange(rooms, layout, Math.max(0.8, Math.min(1.6, camera.aspect)));
    const { box } = plan;
    size = { width: Math.max(8, box.right - box.left), depth: Math.max(6, box.front - box.back), height: (plan.floors.length - 1) * 2.1 + WALL };
    root.position.set(-(box.left + box.right) / 2, FLOOR, -(box.front + box.back) / 2);
    for (const floor of plan.floors) {
      if (!floor.rooms.length) continue;
      const group = new THREE.Group();
      group.position.set(0, floor.y, floor.z);
      root.add(group);
      floor.group = group;
      const { left, right, back, front } = floor.box;
      // what the floor stands on; seen in corridors and under upper floors
      put(group, metric(right - left + 0.3, floor.y + 0.1, front - back + 0.3), materials.paving,
        (left + right) / 2, -(floor.y + 0.1) / 2 - 0.02, (front + back) / 2, Boolean(floor.y));
      for (const room of floor.rooms) buildRoom(group, room, floor);
    }
    for (const item of plan.garden) {
      const group = new THREE.Group();
      group.position.y = -FLOOR;
      root.add(group);
      buildItem(group, item, null);
    }
    buildIsland();
    scene.add(root, scenery);
    scene.updateMatrixWorld(true);
    drawGrid();
    const first = !home;
    home = firstView();
    controls.maxDistance = home.position.distanceTo(home.userData.target) * 1.8;
    if (first) fly(home, false);
    else if (still) {
      const shift = anchor().sub(before);
      camera.position.add(shift);
      controls.target.add(shift);
    } else fly(home, true);
    camera.far = home.far;
    camera.updateProjectionMatrix();
    sky.place(home, size);
    if (state) show(state);
    mark();
    dirty = shadows = true;
  }

  // ---- the camera

  // Goes back until the house fits in the lower part of the picture; the sky needs the rest.
  function firstView() {
    const { width, depth, height } = size;
    const view = camera.clone();
    const target = new THREE.Vector3();
    const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((z) => [
      new THREE.Vector3((x * (width + 1)) / 2, 0, (z * (depth + 1)) / 2),
      new THREE.Vector3((x * (width + 1)) / 2, z < 0 ? height : WALL, (z * (depth + 1)) / 2)]));
    const direction = new THREE.Vector3(0.1, plan.steep ? 0.95 : 0.5, 1).normalize();
    for (let distance = 6; distance < 400; distance *= 1.04) {
      target.set(0, height * 0.35 + distance * 0.1, 0);
      view.position.copy(target).addScaledVector(direction, distance);
      view.lookAt(target);
      view.updateMatrixWorld(true);
      if (corners.every((corner) => {
        const p = corner.clone().project(view);
        return Math.abs(p.x) < 0.94 && p.y > -0.93 && p.y < 0.45;
      })) break;
    }
    view.far = view.position.length() * 8;
    view.updateProjectionMatrix();
    view.userData = { target };
    return view;
  }

  function fly(view, slowly) {
    if (!slowly || calm) {
      flight = null;
      camera.position.copy(view.position);
      controls.target.copy(view.userData.target);
      controls.update();
    } else {
      flight = { from: camera.position.clone(), target: controls.target.clone(), to: view, start: performance.now() };
    }
    dirty = true;
  }

  // Moves the view over the island; keys and the buttons on the picture do the same.
  const DIRECTIONS = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
  function steer(passed) {
    const ahead = controls.target.clone().sub(camera.position).setY(0).normalize();
    const step = (camera.position.distanceTo(controls.target) * Math.min(100, passed)) / 1400;
    for (const way of steering) {
      if (way === "in" || way === "out") {
        const span = camera.position.clone().sub(controls.target);
        const far = THREE.MathUtils.clamp(span.length() * (1 + (way === "in" ? -1 : 1) * Math.min(100, passed) * 0.0012), controls.minDistance, controls.maxDistance);
        camera.position.copy(controls.target).addScaledVector(span.normalize(), far);
        continue;
      }
      const [x, z] = DIRECTIONS[way];
      const move = new THREE.Vector3(-ahead.z * x - ahead.x * z, 0, ahead.x * x - ahead.z * z).multiplyScalar(step);
      camera.position.add(move);
      controls.target.add(move);
    }
    dirty = true;
  }
  // The view never leaves the island.
  function stayHere() {
    const { x, z } = controls.target;
    const dx = THREE.MathUtils.clamp(x, -size.width / 2 - 2, size.width / 2 + 2) - x;
    const dz = THREE.MathUtils.clamp(z, -size.depth / 2 - 2, size.depth / 2 + 2) - z;
    if (!dx && !dz) return;
    controls.target.x += dx;
    controls.target.z += dz;
    camera.position.x += dx;
    camera.position.z += dz;
  }

  // A closer look at one room.
  function visit({ group, room }) {
    const target = group.getWorldPosition(new THREE.Vector3());
    const away = camera.position.clone().sub(controls.target).normalize().multiplyScalar(Math.max(9, Math.max(room.width, room.depth) * 2));
    fly({ position: target.clone().add(away), userData: { target } }, true);
  }

  function travel(now) {
    const share = Math.min(1, (now - flight.start) / 500);
    const eased = 1 - (1 - share) ** 3;
    camera.position.lerpVectors(flight.from, flight.to.position, eased);
    controls.target.lerpVectors(flight.target, flight.to.userData.target, eased);
    if (share === 1) flight = null;
    dirty = true;
  }

  // ---- the moment that is shown

  // news: whether changes are worth a caption, so when it plays, not when the user jumps in time
  function show(next, news = false) {
    const now = performance.now();
    state = next;
    if (!home) return;
    if (sky.show(next.sky)) shadows = true;
    for (const thing of things) {
      const { text = "", more = "" } = next.devices.get(thing.id) ?? {};
      if (thing.text.textContent !== text + more) {
        thing.text.textContent = text + more;
        thing.width = 0;
      }
      if (thing.said === text) continue; // a reading that creeps is not news
      thing.said = text;
      if (!news) continue;
      if (now > thing.news) thing.pop = now;
      thing.news = now + NEWS;
    }
    dirty = true;
  }

  const spot = new THREE.Vector3();
  function paintThings(time, now) {
    lively = sky.raining();
    const shining = [];
    for (const thing of things) {
      const value = state.devices.get(thing.id);
      if (!value) continue;
      const { power, color, lively: moves } = thing.paint(value, time);
      if (power && thing.lamp) shining.push({ power, color, thing });
      const popping = !calm && now - thing.pop < 350;
      const base = thing.id === hovered?.thing?.id && !editing ? 1.05 : 1;
      if (thing.item.spot !== "window" && thing.item.spot !== "strip") {
        thing.group.scale.setScalar(base + (popping ? 0.18 * Math.sin(((now - thing.pop) / 350) * Math.PI) : 0));
      }
      lively ||= Boolean(moves || value.wave || popping || now < thing.news);
    }
    shining.sort((a, b) => b.power - a.power);
    lights.forEach((light, i) => {
      const lamp = shining[i];
      light.intensity = lamp ? 7 * lamp.power : 0;
      if (!lamp) return;
      light.color.copy(lamp.color);
      light.position.copy(lamp.thing.group.localToWorld(spot.set(...lamp.thing.lamp)));
    });
    if (sky.raining()) sky.fall(time);
  }

  // Labels that would cover each other move up, the ones in front first.
  function paintLabels(now) {
    const { clientWidth: width, clientHeight: height } = host;
    const all = !editing && things.length <= FEW && width > 640;
    const taken = [];
    const visible = [];
    const locate = (entry, place, shown, above) => {
      const p = shown ? entry.group.localToWorld(spot.set(...place)).project(camera) : null;
      const hidden = !p || p.z > 1 || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05;
      if (entry.label.hidden !== hidden) entry.label.hidden = hidden;
      if (!hidden) visible.push({ entry, above, x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height });
    };
    for (const entry of roomLabels) locate(entry, entry.spot, true, false);
    for (const thing of things) {
      const near = thing === hovered?.thing || thing === drag?.target.thing;
      thing.label.classList.toggle("near", near);
      locate(thing, [0, thing.height, 0], all || near || now < thing.news, true);
    }
    for (const { entry } of visible) { // measured once for every text, all before any is moved
      if (entry.width) continue;
      entry.width = entry.label.offsetWidth;
      entry.tall = entry.label.offsetHeight;
    }
    visible.sort((a, b) => a.above - b.above || b.y - a.y);
    for (const { entry, above, x, y } of visible) {
      const { width: w, tall: h, label } = entry;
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

  // ---- the pointer

  const ray = new THREE.Raycaster();
  function aimRay({ clientX, clientY }) {
    const area = surface.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((clientX - area.left) / area.width) * 2 - 1, 1 - ((clientY - area.top) / area.height) * 2), camera);
    return clientX >= area.left && clientX <= area.right && clientY >= area.top && clientY <= area.bottom;
  }
  function under(event, wanted) {
    aimRay(event);
    return ray.intersectObjects(hits.filter((h) => wanted(h.userData)))[0]?.object.userData ?? null;
  }
  // Where the ray meets the level on which a group stands, in the group's own numbers.
  function onLevel(group) {
    const height = group.getWorldPosition(new THREE.Vector3()).y;
    const point = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -height), new THREE.Vector3());
    return point && group.worldToLocal(point);
  }

  function frameAt(parent, x, z, w, h, d, legal) {
    parent.localToWorld(outline.position.set(x, 0.02, z));
    outline.scale.set(w, h, d);
    outline.material.color.set(legal ? "#d5e84a" : "#ff4b3a");
    outline.visible = true;
    dirty = true;
  }
  const outlineOf = (target, legal = true) => (target.item
    ? frameAt(target.group.parent, target.group.position.x, target.group.position.z, target.item.width, target.thing?.height ?? 1, Math.max(0.5, target.item.depth), legal)
    : frameAt(target.group.parent, target.group.position.x, target.group.position.z, target.room.width, walls ? WALL : LOW, target.room.depth, legal));

  function grab(event) {
    // The name of a room is its handle: in a crowded room there is no free floor to take.
    const target = roomLabels.find(({ label }) => label === event.target) ?? under(event, () => true);
    if (!target) return false;
    aimRay(event);
    const point = onLevel(target.group.parent);
    if (!point) return false;
    const { x, z } = target.group.position;
    drag = { target, id: event.pointerId, start: { x, z }, shift: { x: x - point.x, z: z - point.z }, at: { x, z, legal: true } };
    try { surface.setPointerCapture(event.pointerId); } catch { /* the pointer is already gone */ }
    outlineOf(target);
    return true;
  }
  function pull(event) {
    aimRay(event);
    const { target, shift, at } = drag;
    const point = onLevel(target.group.parent);
    if (!point) return;
    const [x, z] = [point.x + shift.x, point.z + shift.z];
    const { item, room, floor } = target;
    const next = !item ? moveRoom(floor, room, x, z) : room ? moveItem(room, item, x, z) : moveInGarden(plan, item, x, z);
    if (next.x === at.x && next.z === at.z) return;
    drag.at = next;
    target.group.position.set(next.x, 0.12, next.z);
    outlineOf(target, next.legal);
    shadows = true;
  }
  function release(dropped) {
    const { target, start, at } = drag;
    drag = null;
    const moved = at.x !== start.x || at.z !== start.z;
    const done = dropped && moved && at.legal;
    const { x, z } = done ? at : start;
    target.group.position.set(x, 0, z);
    outline.visible = false;
    dirty = shadows = true;
    if (dropped && !moved) select(target);
    if (!done) return;
    if (target.item) onArrange({ rooms: {}, items: { [target.item.key]: [x, z] } });
    else onArrange({ rooms: roomsWith(target.floor, target.room.key, x, z), items: {} });
  }
  function select(target) {
    const room = target?.room;
    const item = target?.item;
    selected = item?.key ?? room?.key ?? null;
    mark();
    onSelect(target ? { item, room: room && { key: room.key, label: room.label, width: room.width, depth: room.depth, least: room.least, look: room.look } } : null);
  }
  // After every rebuild the marked thing is a new one.
  function mark() {
    const target = editing && selected && hits.map((h) => h.userData).find((data) => (data.item ?? data.room).key === selected);
    chosen.visible = Boolean(target);
    dirty = true;
    if (!target) return;
    outlineOf(target);
    chosen.position.copy(outline.position);
    chosen.scale.copy(outline.scale);
    outline.visible = false;
  }

  // Once a room is moved by hand, its neighbours have to stay where they are too.
  const roomsWith = (floor, key, x, z) => ({ ...Object.fromEntries(floor.rooms.map((room) => [room.key, [room.x, room.z]])), ...(key ? { [key]: [x, z] } : {}) });

  // Shows where the new thing would stand; gives its place or null.
  function aim(event) {
    if (!aimRay(event)) { outline.visible = false; dirty = true; return null; }
    if (armed.room) {
      const floor = plan.floors[0];
      const parent = floor.group || root;
      const point = onLevel(parent);
      if (!point) return null;
      const at = moveRoom(floor, newRoom, point.x, point.z);
      frameAt(parent, at.x, at.z, newRoom.width, WALL, newRoom.depth, at.legal);
      return at.legal ? { room: null, level: floor.level, x: at.x, z: at.z, rooms: roomsWith(floor) } : null;
    }
    const item = newItem(armed);
    const target = item.spot === "garden" ? null : under(event, (data) => !data.item);
    if (target) {
      const point = onLevel(target.group);
      const at = moveItem(target.room, item, point.x, point.z);
      frameAt(target.group, at.x, at.z, item.width, item.spot === "lamp" ? 1.9 : 1.3, Math.max(0.5, item.depth), at.legal);
      return at.legal ? { room: target.room.key, level: target.room.level, x: at.x, z: at.z } : null;
    }
    const point = onLevel(root);
    if (!point) return null;
    const at = moveInGarden(plan, item, point.x, point.z);
    const legal = !armed.furniture && at.legal;
    frameAt(root, at.x, at.z, item.width, 1, Math.max(0.5, item.depth), legal);
    return legal ? { room: null, level: null, x: at.x, z: at.z } : null;
  }
  function drop(event) {
    const place = aim(event);
    if (!place) return false;
    const thing = armed;
    arm(null);
    onPlace({ ...thing, ...place });
    return true;
  }
  function arm(thing) {
    armed = thing;
    outline.visible = false;
    surface.style.cursor = thing ? "crosshair" : "";
    dirty = true;
  }

  let pressed = null;
  const KEYS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", KeyA: "left", KeyD: "right", KeyW: "up", KeyS: "down" };
  window.addEventListener("keydown", (event) => {
    if (!KEYS[event.code] || event.ctrlKey || event.metaKey || event.altKey || !host.clientWidth) return;
    if (event.target.closest?.("input, select, textarea, [contenteditable], .dialog")) return;
    event.preventDefault();
    flight = null;
    steering.add(KEYS[event.code]);
  }, { signal: listening.signal });
  window.addEventListener("keyup", (event) => steering.delete(KEYS[event.code]), { signal: listening.signal });
  window.addEventListener("blur", () => steering.clear(), { signal: listening.signal });

  const pad = document.createElement("div");
  pad.className = "house-pad";
  for (const [way, sign, name] of [["up", "▲", tr("Widok w głąb")], ["left", "◀", tr("Widok w lewo")], ["right", "▶", tr("Widok w prawo")],
    ["down", "▼", tr("Widok do przodu")], ["in", "+", tr("Przybliż")], ["out", "−", tr("Oddal")]]) {
    const button = document.createElement("button");
    Object.assign(button, { type: "button", className: way, textContent: sign, title: name });
    button.setAttribute("aria-label", name);
    button.addEventListener("pointerdown", () => { flight = null; steering.add(way); });
    for (const end of ["pointerup", "pointerleave", "pointercancel"]) button.addEventListener(end, () => steering.delete(way));
    button.addEventListener("contextmenu", (event) => event.preventDefault());
    button.addEventListener("click", (event) => { if (!event.detail) { steering.clear(); steering.add(way); steer(100); steering.clear(); } }); // from the keyboard
    pad.append(button);
  }
  host.append(pad);
  const listen = (kind, run) => host.addEventListener(kind, run, { capture: true, signal: listening.signal });
  // In the capture phase, so before the camera takes the pointer.
  listen("pointerdown", (event) => {
    pressed = null;
    const handle = editing && !armed && event.target.className === "room-label";
    if ((event.target !== surface && !handle) || event.button) return;
    pressed = { x: event.clientX, y: event.clientY };
    flight = null;
    if (editing && !armed && !drag) controls.enabled = !grab(event);
  });
  listen("pointermove", (event) => {
    if (drag) { if (event.pointerId === drag.id) pull(event); return; }
    if (event.target !== surface) return;
    if (armed) { aim(event); return; }
    if (event.pointerType === "touch" || event.buttons) return;
    const target = under(event, (data) => (editing ? true : Boolean(data.thing)));
    if (target === hovered) return;
    hovered = target;
    surface.style.cursor = target && (editing ? "grab" : target.thing.touch ? "pointer" : "");
    if (editing && target) outlineOf(target); else outline.visible = false;
    dirty = true;
  });
  listen("pointerup", (event) => {
    if (drag) {
      if (event.pointerId === drag.id) { release(true); controls.enabled = true; }
      return;
    }
    if (!pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 6) return;
    if (armed) { drop(event); return; }
    if (editing) { select(null); return; }
    const target = under(event, (data) => Boolean(data.thing));
    hovered = target;
    dirty = true;
    if (!target?.thing.touch) return;
    target.thing.pop = performance.now();
    onTouch(target.thing.id);
  });
  listen("dblclick", (event) => {
    if (event.target !== surface || armed) return;
    const target = under(event, (data) => !data.item);
    if (target) visit(target);
  });
  listen("pointercancel", () => { if (drag) { release(false); controls.enabled = true; } });
  controls.addEventListener("change", () => { dirty = true; });

  // One finger scrolls the page on a phone and two turn the house; when arranging, one finger moves things.
  function fingers() {
    if (!coarse) return;
    controls.touches = { ONE: editing ? THREE.TOUCH.ROTATE : null, TWO: editing ? THREE.TOUCH.DOLLY_PAN : THREE.TOUCH.DOLLY_ROTATE };
    surface.style.touchAction = editing ? "none" : "pan-y";
  }
  fingers();

  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (!width || !height) return;
    renderer.setSize(width, height);
    const before = camera.aspect;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (home && Math.abs(before - camera.aspect) > 0.05) {
      home = firstView();
      fly(home, false);
      sky.place(home, size);
      if (state) show(state);
    }
    dirty = shadows = true;
  }
  const watcher = new ResizeObserver(resize);
  watcher.observe(host);
  resize();

  function dispose() {
    if (gone) return;
    gone = true;
    listening.abort();
    watcher.disconnect();
    controls.dispose();
    clear();
    sky.dispose();
    assets.dispose();
    for (const item of [unit, flat, outline.geometry, outline.material, chosen.material, grid.geometry, grid.material]) item.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }

  // On a slow computer the picture gets less sharp rather than jerky.
  let ticked = 0;
  let slow = 0;
  let last = 0;
  function pace(now) {
    const passed = now - last;
    last = now;
    if (passed > 200) return; // it was resting
    slow = Math.max(0, slow + (passed > 30 ? 1 : -1));
    if (slow < 40 || sharpness <= 0.75) return;
    slow = 0;
    sharpness = Math.max(0.75, sharpness * 0.8);
    renderer.setPixelRatio(sharpness);
  }

  function frame() {
    if (gone) return undefined;
    if (!host.isConnected) return dispose();
    requestAnimationFrame(frame);
    const now = performance.now();
    if (flight) travel(now);
    if (steering.size) steer(now - ticked);
    ticked = now;
    controls.update();
    if (!flight) stayHere();
    if (!state || !plan || !(dirty || (lively && !calm))) return undefined;
    dirty = false;
    pace(now);
    paintThings(calm ? 0 : now / 1000, now);
    renderer.shadowMap.needsUpdate = shadows;
    shadows = false;
    renderer.render(scene, camera);
    paintLabels(now);
    return undefined;
  }
  requestAnimationFrame(frame);

  return {
    build, show, dispose, arm, drop,
    aim: (event) => armed && aim(event),
    reset() { if (home) fly(home, true); },
    showWalls(on) { walls = on; }, // from the next build
    // Where the rooms of the floor stand after one of them has got new measures.
    resized(key, width, depth) {
      const floor = plan.floors.find((f) => f.rooms.some((room) => room.key === key));
      return resizeRoom(floor, floor.rooms.find((room) => room.key === key), width, depth);
    },
    edit(on) {
      editing = on;
      select(null);
      grid.visible = on;
      hovered = null;
      arm(null);
      fingers();
    },
    // Where a thing is on the screen, for tests.
    locate(id) {
      const box = hits.find(({ userData: { item, room } }) => (item ?? room).key === id);
      const at = box.localToWorld(new THREE.Vector3(0, 0.35, 0)).project(camera); // near the top, where less is in the way
      const area = surface.getBoundingClientRect();
      return [area.left + ((at.x + 1) / 2) * area.width, area.top + ((1 - at.y) / 2) * area.height];
    },
    stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, sharpness }),
  };
}
