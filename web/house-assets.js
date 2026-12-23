// Textures, materials and shapes of the house. Everything is made here in code, so there is nothing to download,
// and everything is shared: a hundred lamps are one shape on the graphics card.
import * as THREE from "./three.module.min.js";
import { WINDOW } from "./house-plan.js";

// The same "random" numbers every time, so the garden does not change with every edit.
export function dice(seed) {
  let state = seed;
  return () => { state = (state * 16807) % 2147483647; return state / 2147483647; };
}

// ---- textures

function canvasTexture(size, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  draw(canvas.getContext("2d"), size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// shade(x, y): brightness from 0 to 1, or how much is covered when it is see-through.
// It repeats every given number of metres.
function pattern(size, metres, shade, { tint = [1, 1, 1], seeThrough = false } = {}) {
  const texture = canvasTexture(size, (c) => {
    const image = c.createImageData(size, size);
    const { data } = image;
    for (let y = 0, at = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1, at += 4) {
        const light = shade(x, y) * 255;
        data[at] = light * tint[0];
        data[at + 1] = light * tint[1];
        data[at + 2] = light * tint[2];
        data[at + 3] = seeThrough ? light : 255;
      }
    }
    c.putImageData(image, 0, 0);
  });
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.setScalar(1 / metres);
  texture.anisotropy = 4;
  return texture;
}

// Smooth noise that fits its own edges; more cells one way make streaks.
function noise(size, across, down, seed) {
  const roll = dice(seed);
  const grid = Float32Array.from({ length: across * down }, roll);
  const ease = (t) => t * t * (3 - 2 * t);
  return (px, py) => {
    const x = (px / size) * across;
    const y = (py / size) * down;
    const left = Math.floor(x);
    const top = Math.floor(y);
    const right = (left + 1) % across;
    const fx = ease(x - left);
    const fy = ease(y - top);
    const upper = top * across;
    const lower = ((top + 1) % down) * across;
    return (grid[upper + left] * (1 - fx) + grid[upper + right] * fx) * (1 - fy)
      + (grid[lower + left] * (1 - fx) + grid[lower + right] * fx) * fy;
  };
}

function wood() {
  const roll = dice(31);
  const planks = Array.from({ length: 8 }, () => ({ joint: Math.floor(roll() * 256), tones: [0.8 + roll() * 0.2, 0.8 + roll() * 0.2] }));
  const grain = noise(256, 6, 128, 5);
  const wide = noise(256, 3, 32, 9);
  return pattern(256, 1.8, (x, y) => {
    const plank = planks[y >> 5];
    const along = (x + plank.joint) & 255;
    if ((y & 31) === 0 || along === 0 || along === 128) return 0.5;
    return plank.tones[along >> 7] * (0.84 + 0.1 * grain(x, y) + 0.08 * wide(x, y));
  });
}

function ceramic() {
  const roll = dice(77);
  const tones = Array.from({ length: 16 }, () => 0.9 + roll() * 0.1);
  return pattern(128, 1.6, (x, y) => ((x & 31) < 2 || (y & 31) < 2 ? 0.68 : tones[(y >> 5) * 4 + (x >> 5)]));
}

function paving() {
  const roll = dice(12);
  const tones = Array.from({ length: 8 }, () => 0.78 + roll() * 0.2);
  const rough = noise(128, 32, 32, 3);
  return pattern(128, 2, (x, y) => {
    const row = y >> 5;
    const along = (x + (row & 1) * 32) & 127;
    return (y & 31) < 2 || (along & 63) < 2 ? 0.55 : tones[row * 2 + (along >> 6)] * (0.9 + 0.1 * rough(x, y));
  });
}

function plaster() {
  const fine = noise(128, 48, 48, 21);
  const broad = noise(128, 5, 5, 22);
  return pattern(128, 2.5, (x, y) => 0.9 + 0.06 * fine(x, y) + 0.04 * broad(x, y));
}

function grass() {
  const roll = dice(8);
  const blades = noise(256, 96, 48, 41);
  const broad = noise(256, 6, 6, 42);
  return pattern(256, 6, (x, y) => 0.68 + 0.22 * blades(x, y) + 0.14 * broad(x, y) + 0.05 * roll(), { tint: [0.55, 0.74, 0.4] });
}

// Darker towards the walls: what a light in the room could not reach. Cheaper than computing it.
const corners = () => pattern(64, 1, (x, y) => 0.42 * Math.exp(-Math.min(x, 63 - x, 63 - y) / 5), // the front is open
  { tint: [0, 0, 0], seeThrough: true });

const glow = () => canvasTexture(128, (c, size) => {
  const g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,.45)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = g;
  c.fillRect(0, 0, size, size);
});

const cloud = () => canvasTexture(256, (c) => {
  for (const [x, y, r] of [[70, 150, 45], [115, 120, 58], [165, 135, 50], [200, 158, 34], [130, 160, 50]]) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "rgba(255,255,255,.95)");
    g.addColorStop(0.6, "rgba(255,255,255,.7)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = g;
    c.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
});

const slats = () => {
  const texture = canvasTexture(32, (c, size) => {
    c.fillStyle = "#c9d0d3";
    c.fillRect(0, 0, size, size);
    c.fillStyle = "#7d868b";
    c.fillRect(0, size - 6, size, 6);
  });
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
};

// phase: 0 new, 0.5 full, 1 new again; seen from the northern hemisphere
export const moonTexture = (phase) => canvasTexture(256, (c, size) => {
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

// ---- shapes

// Joins many simple shapes, each of its own colour, into one: a sofa is then drawn at once, not in ten parts.
export function mould() {
  const parts = [];
  const add = (geometry, color, x, y, z) => {
    geometry.translate(x, y, z);
    parts.push({ geometry, color: new THREE.Color(color) });
    return api;
  };
  const api = {
    box(w, h, d, color, x, y, z) {
      const geometry = new THREE.BoxGeometry(w, h, d);
      const uv = geometry.attributes.uv; // in metres, so that a texture has the same scale everywhere
      const sides = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
      for (let i = 0; i < 24; i += 1) uv.setXY(i, uv.getX(i) * sides[i >> 2][0], uv.getY(i) * sides[i >> 2][1]);
      return add(geometry, color, x, y, z);
    },
    tube: (top, bottom, h, color, x, y, z, sides = 14) => add(new THREE.CylinderGeometry(top, bottom, h, sides), color, x, y, z),
    wheel: (r, w, color, x, y, z) => add(new THREE.CylinderGeometry(r, r, w, 14).rotateZ(Math.PI / 2), color, x, y, z),
    disc: (r, w, color, x, y, z) => add(new THREE.CylinderGeometry(r, r, w, 20).rotateX(Math.PI / 2), color, x, y, z),
    ball: (r, color, x, y, z, flat = 1) => add(new THREE.SphereGeometry(r, 10, 7).scale(1, flat, 1), color, x, y, z),
    done() {
      const count = parts.reduce((sum, { geometry }) => sum + geometry.attributes.position.count, 0);
      const arrays = { position: new Float32Array(count * 3), normal: new Float32Array(count * 3), uv: new Float32Array(count * 2) };
      const colors = new Float32Array(count * 3);
      const index = [];
      let start = 0;
      for (const { geometry, color } of parts) {
        const own = geometry.attributes.position.count;
        for (const [name, array] of Object.entries(arrays)) array.set(geometry.attributes[name].array, start * (name === "uv" ? 2 : 3));
        for (let i = start; i < start + own; i += 1) color.toArray(colors, i * 3);
        for (const i of geometry.index.array) index.push(i + start);
        start += own;
        geometry.dispose();
      }
      const joined = new THREE.BufferGeometry();
      for (const [name, array] of Object.entries(arrays)) joined.setAttribute(name, new THREE.BufferAttribute(array, name === "uv" ? 2 : 3));
      joined.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      joined.setIndex(index);
      return joined;
    },
  };
  return api;
}

const WOOD = "#9a6b43";
const DARK = "#30363a";
const METAL = "#555d62";
const WHITE = "#f7f6f2";

const SHAPES = {
  // devices
  lampStand: () => mould().tube(0.2, 0.24, 0.06, METAL, 0, 0.03, 0).tube(0.03, 0.03, 1.4, METAL, 0, 0.73, 0, 8).done(),
  shade: () => mould().tube(0.17, 0.32, 0.36, "#fff", 0, 1.55, 0, 18).done(),
  globe: () => new THREE.SphereGeometry(0.24, 18, 12).translate(0, 1.55, 0),
  windowFrame() {
    const { width: w, height: h } = WINDOW;
    const shape = mould().box(w, 0.07, 0.16, METAL, 0, h / 2, 0.02).box(w, 0.07, 0.24, METAL, 0, -h / 2, 0.05)
      .box(0.04, h, 0.05, METAL, 0, 0, 0).box(w + 0.12, 0.2, 0.22, WHITE, 0, h / 2 + 0.1, 0.1);
    for (const side of [-1, 1]) shape.box(0.07, h, 0.16, METAL, (side * w) / 2, 0, 0.02);
    return shape.done();
  },
  glass: () => new THREE.PlaneGeometry(WINDOW.width, WINDOW.height),
  blind: () => new THREE.BoxGeometry(WINDOW.width - 0.08, WINDOW.height, 0.05),
  arrow: () => new THREE.ConeGeometry(0.17, 0.32, 4),
  radiator() {
    const shape = mould().box(1.05, 0.05, 0.1, "#fff", 0, 0.16, 0);
    for (let i = -3; i <= 3; i += 1) shape.box(0.1, 0.62, 0.14, "#fff", i * 0.145, 0.42, 0);
    return shape.done();
  },
  climate: () => mould().box(0.8, 1.15, 0.42, WHITE, 0, 0.6, 0).box(0.7, 0.05, 0.02, "#9aa4a8", 0, 0.35, 0.22).box(0.7, 0.05, 0.02, "#9aa4a8", 0, 0.25, 0.22).done(),
  recuperator: () => mould().box(0.8, 0.85, 0.42, WHITE, 0, 0.45, 0).tube(0.09, 0.09, 0.5, "#b8bfc2", -0.2, 1.1, 0).tube(0.09, 0.09, 0.5, "#b8bfc2", 0.2, 1.1, 0).done(),
  coldRotor: () => rotor("#6fb7e8"),
  airRotor: () => rotor("#a9b82b"),
  post: () => mould().box(0.42, 0.8, 0.42, METAL, 0, 0.4, 0).box(0.46, 0.05, 0.46, DARK, 0, 0.79, 0).done(),
  button: () => new THREE.CylinderGeometry(0.16, 0.16, 0.12, 18),
  sprinkler() {
    const shape = mould().tube(0.2, 0.24, 0.06, DARK, 0, 0.05, 0).box(0.07, 0.3, 0.07, METAL, 0, 0.18, 0);
    const roll = dice(311);
    for (let i = 0; i < 14; i += 1) {
      const [angle, far] = [roll() * 6.28, 0.35 + roll() * 0.65];
      const [x, z] = [Math.cos(angle) * far, Math.sin(angle) * far];
      shape.box(0.02, 0.16, 0.02, "#4d8a4a", x, 0.08, z).ball(0.07, ["#e8574f", "#f0c43c", "#d879c9", "#ffffff"][i % 4], x, 0.18, z, 0.6);
    }
    return shape.done();
  },
  // furniture, every piece facing the front
  sofa: () => mould().box(2, 0.3, 0.85, "#4f7f8f", 0, 0.3, 0).box(2, 0.5, 0.22, "#456f7d", 0, 0.6, 0.32).box(0.2, 0.5, 0.85, "#456f7d", -0.9, 0.42, 0)
    .box(0.2, 0.5, 0.85, "#456f7d", 0.9, 0.42, 0).box(0.72, 0.12, 0.6, "#6a9cab", -0.38, 0.5, -0.08).box(0.72, 0.12, 0.6, "#6a9cab", 0.38, 0.5, -0.08)
    .box(0.4, 0.3, 0.12, "#e2b04a", -0.6, 0.68, 0.15).done(),
  armchair: () => mould().box(0.85, 0.3, 0.8, "#b5654a", 0, 0.3, 0).box(0.85, 0.55, 0.2, "#a1573e", 0, 0.62, 0.3).box(0.16, 0.45, 0.8, "#a1573e", -0.35, 0.42, 0)
    .box(0.16, 0.45, 0.8, "#a1573e", 0.35, 0.42, 0).done(),
  table: () => legs(mould().box(1, 0.06, 0.6, WOOD, 0, 0.4, 0), 0.42, 0.22, 0.38).box(0.3, 0.03, 0.2, "#d8dcd2", 0.2, 0.45, 0).done(),
  dining() {
    const shape = legs(mould().box(1.3, 0.07, 0.8, WOOD, 0, 0.74, 0), 0.55, 0.32, 0.72).ball(0.12, "#c94f3d", 0, 0.85, 0, 0.7);
    for (const [x, back] of [[-0.35, -0.6], [0.35, -0.6], [-0.35, 0.6], [0.35, 0.6]]) {
      shape.box(0.38, 0.42, 0.34, "#c9a878", x, 0.21, back).box(0.38, 0.5, 0.05, "#b9956a", x, 0.65, back * 1.24);
    }
    return shape.done();
  },
  counter: () => mould().box(2.2, 0.85, 0.65, "#dfe4e2", 0, 0.43, 0).box(2.24, 0.06, 0.7, "#5b5147", 0, 0.88, 0).box(0.6, 0.02, 0.5, DARK, -0.6, 0.92, 0)
    .box(0.55, 0.02, 0.4, "#9aa4a8", 0.5, 0.92, 0).box(0.04, 0.3, 0.04, "#9aa4a8", 0.5, 1.05, -0.22).box(0.55, 0.55, 0.02, DARK, -0.6, 0.45, 0.33).done(),
  tub: () => mould().box(1.8, 0.55, 0.8, WHITE, 0, 0.28, 0).box(1.56, 0.02, 0.56, "#7cc3df", 0, 0.56, 0).box(0.06, 0.25, 0.06, "#9aa4a8", 0.75, 0.68, 0).done(),
  basin: () => mould().tube(0.1, 0.14, 0.75, WHITE, 0, 0.38, 0).box(0.6, 0.16, 0.45, WHITE, 0, 0.8, 0).box(0.44, 0.02, 0.3, "#a9d5e5", 0, 0.88, 0.02).done(),
  bed: () => mould().box(1.7, 0.3, 2.1, WOOD, 0, 0.2, 0).box(1.6, 0.2, 2, WHITE, 0, 0.42, 0).box(1.64, 0.1, 1.3, "#7a6bb0", 0, 0.52, 0.36)
    .box(1.7, 0.9, 0.1, WOOD, 0, 0.5, -1.02).box(0.6, 0.14, 0.4, "#ffffff", -0.4, 0.58, -0.68).box(0.6, 0.14, 0.4, "#ffffff", 0.4, 0.58, -0.68).done(),
  desk: () => legs(mould().box(1.5, 0.06, 0.7, WOOD, 0, 0.74, -0.25), 0.68, 0.28, 0.72, -0.25).box(0.65, 0.4, 0.04, DARK, 0, 1.05, -0.4).box(0.08, 0.12, 0.06, DARK, 0, 0.82, -0.4)
    .box(0.5, 0.02, 0.18, "#d8dcd2", 0, 0.78, -0.12).box(0.48, 0.08, 0.48, "#3e4a50", 0, 0.45, 0.35).tube(0.04, 0.2, 0.42, DARK, 0, 0.21, 0.35).box(0.48, 0.5, 0.06, "#3e4a50", 0, 0.76, 0.58).done(),
  plant: () => mould().tube(0.2, 0.15, 0.32, "#b5654a", 0, 0.16, 0).ball(0.3, "#4d8a4a", 0, 0.62, 0, 1.2).ball(0.2, "#5fa05a", 0.14, 0.85, 0.05, 1.2).ball(0.18, "#437c41", -0.15, 0.78, -0.06, 1.2).done(),
  car() {
    const shape = mould().box(1.7, 0.5, 3.4, "#c23b33", 0, 0.5, 0).box(1.5, 0.42, 1.7, "#2f3b44", 0, 0.95, -0.15).box(1.4, 0.05, 1.5, "#c23b33", 0, 1.18, -0.15)
      .box(0.35, 0.14, 0.03, "#fff3c4", -0.55, 0.55, 1.71).box(0.35, 0.14, 0.03, "#fff3c4", 0.55, 0.55, 1.71);
    for (const x of [-0.8, 0.8]) for (const z of [-1.1, 1.1]) shape.wheel(0.3, 0.2, "#22272a", x, 0.3, z);
    return shape.done();
  },
  // garden
  tree: () => mould().tube(0.09, 0.14, 0.7, "#7a5638", 0, 0.35, 0, 7).tube(0, 0.75, 1.1, "#3f7a40", 0, 1.1, 0, 8).tube(0, 0.58, 0.95, "#4d8a4a", 0, 1.65, 0, 8).tube(0, 0.4, 0.8, "#5c9a55", 0, 2.15, 0, 8).done(),
  bush: () => mould().ball(0.42, "#4b8748", 0, 0.25, 0, 0.8).ball(0.3, "#5fa05a", 0.32, 0.2, 0.1, 0.8).ball(0.28, "#437c41", -0.3, 0.2, -0.05, 0.8).done(),
  stone: () => mould().ball(0.3, "#9b9a92", 0, 0.08, 0, 0.6).ball(0.18, "#b0aea4", 0.3, 0.05, 0.08, 0.6).done(),
  tuft: () => mould().tube(0, 0.03, 0.26, "#6fa04e", 0, 0.13, 0, 4).tube(0, 0.03, 0.2, "#7fb058", 0.06, 0.1, 0.03, 4).tube(0, 0.03, 0.18, "#5f9044", -0.05, 0.09, 0.04, 4).done(),
};

function legs(shape, x, z, height, shift = 0) {
  for (const a of [-x, x]) for (const b of [-z, z]) shape.box(0.06, height, 0.06, "#7a5638", a, height / 2, b + shift);
  return shape;
}

function rotor(color) {
  const shape = mould().disc(0.27, 0.05, DARK, 0, 0, 0);
  for (const [x, y] of [[0.13, 0], [-0.13, 0], [0, 0.13], [0, -0.13]]) shape.box(x ? 0.23 : 0.09, y ? 0.23 : 0.09, 0.02, color, x, y, 0.04);
  return shape.done();
}

export function createAssets() {
  const textures = { glow: glow(), cloud: cloud(), slats: slats(), wood: wood(), ceramic: ceramic(), paving: paving(), plaster: plaster(), grass: grass(), corners: corners() };
  textures.corners.repeat.set(1, 1);
  const lambert = (options) => new THREE.MeshLambertMaterial(options);
  const materials = {
    solid: lambert({ vertexColors: true }),
    wall: lambert({ vertexColors: true, map: textures.plaster }),
    paving: lambert({ color: "#d9d3c5", map: textures.paving }),
    grass: lambert({ map: textures.grass }),
    soil: lambert({ color: "#8a6a4c" }),
    glass: lambert({ color: "#bfe0f5", transparent: true, opacity: 0.28, side: THREE.DoubleSide }),
    corners: new THREE.MeshBasicMaterial({ map: textures.corners, transparent: true, depthWrite: false }),
    arrow: new THREE.MeshBasicMaterial({ color: "#e06a10" }),
    ...Object.fromEntries(["#d9b483", "#c69c6c", "#e0c79f", "#b3906a", "#cdbfa8"].map((tone, i) => [`wood${i}`, lambert({ color: tone, map: textures.wood })])),
    ceramic: lambert({ color: "#dbe6e8", map: textures.ceramic }),
  };
  const shapes = {};
  return {
    mould,
    textures,
    materials,
    // Made when first needed: most houses have no garage.
    shape: (name) => (shapes[name] ||= SHAPES[name]()),
    floor: (room) => ({ bath: materials.ceramic, kitchen: materials.ceramic, garage: materials.paving }[room.kind] || materials[`wood${room.index % 5}`]),
    dispose() {
      for (const item of [...Object.values(textures), ...Object.values(materials), ...Object.values(shapes)]) item.dispose();
    },
  };
}
