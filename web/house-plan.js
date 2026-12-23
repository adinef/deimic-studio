// Where everything in the house stands. Only numbers, no drawing, so it is easy to test.
// Rooms have x, z of their middle on their floor; things have x, z from the middle of their room.
// layout: what the user arranged by hand. rooms: { key: [x, z] }, items: { key: [x, z] },
// looks: { room key: { width, depth, wall, floor } }, furniture: [{ id, kind, room, turn }]
import { tr } from "./i18n.js";

export const GRID = 0.5;
export const DEPTH = 5; // of a room, unless the user made it longer
export const LIMITS = { width: 20, depth: 15, shortest: 3 };
export const STEP = 2.1; // how much higher every next floor stands when all are shown
export const WINDOW = { width: 1.2, bottom: 0.85, height: 1.35 };
const CORRIDOR = 2; // between two rows of one floor, so that walls do not hide what is behind them
const LAWN = 2.5; // how far from the house a thing in the garden may stand

export const SPOT = { output: "lamp", dimmer: "lamp", rgb: "strip", roller: "window", heating: "unit", climate: "unit",
  recuperator: "unit", input: "unit", watering: "garden" };
const SIZE = { lamp: [0.8, 0.8], unit: [1, 0.7], window: [WINDOW.width + 0.1, 0.4], garden: [2, 2] };

// kind: [width, depth]; furniture is only for looks and stands where the user puts it.
export const FURNITURE = { sofa: [2, 0.9], table: [1, 0.6], dining: [1.5, 1.5], counter: [2.2, 0.7], bed: [1.7, 2.1],
  desk: [1.5, 1.3], tub: [1.8, 0.8], basin: [0.6, 0.5], plant: [0.5, 0.5] };

// What the user can choose: name: [caption, colour, texture]
export const FLOORS = { oak: [tr("Jasne drewno"), "#d9b483", "wood"], walnut: [tr("Ciemne drewno"), "#9b7350", "wood"],
  white: [tr("Jasne płytki"), "#dbe6e8", "ceramic"], slate: [tr("Ciemne płytki"), "#7e8b92", "ceramic"],
  carpet: [tr("Szara wykładzina"), "#a3a7ab", "plaster"], concrete: [tr("Bruk"), "#d0c9bb", "paving"] };
export const WALLS = { cream: [tr("Kremowe"), "#f1ede2"], grey: [tr("Szare"), "#c3c8ca"], blue: [tr("Niebieskie"), "#a9c8de"],
  green: [tr("Zielone"), "#b4cda4"], yellow: [tr("Żółte"), "#f0d894"], brick: [tr("Ceglane"), "#d39a80"] };

const snap = (value, grid = GRID) => Math.round(value / grid) * grid;
const clamp = (value, low, high) => (low > high ? 0 : Math.min(high, Math.max(low, value)));
const spread = (count, width, index) => ((index + 0.5) / count - 0.5) * width;
const touching = (a, b) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 0.01 && Math.abs(a.z - b.z) < (a.depth + b.depth) / 2 - 0.01;

// ---- inside a room

function roomWidth(devices) {
  const count = (spot) => devices.filter((d) => SPOT[d.type] === spot).length;
  return Math.ceil(Math.max(4, count("window") * 1.9, Math.ceil(count("lamp") / 2) * 1.5 + 0.5, count("unit") * 1.4 + 0.5) / GRID) * GRID;
}

export const clampItem = (item, room, x, z) => [
  clamp(x, -(room.width - item.width) / 2 + 0.1, (room.width - item.width) / 2 - 0.1),
  item.spot === "window" || item.spot === "strip" ? item.z
    : clamp(z, -(room.depth - item.depth) / 2 + 0.1, (room.depth - item.depth) / 2 - 0.1),
];

function placeDevices(room) {
  const back = -room.depth / 2;
  const of = (spot) => room.devices.filter((d) => SPOT[d.type] === spot);
  const items = [];
  const add = (device, x, z, width = SIZE[SPOT[device.type]][0]) => items.push({
    key: device.id, spot: SPOT[device.type], device, x, z, width, depth: (SIZE[SPOT[device.type]] || [0, 0.3])[1] });
  of("window").forEach((d, i, all) => add(d, spread(all.length, room.width, i), back));
  of("strip").forEach((d, i, all) => add(d, spread(all.length, room.width - 0.3, i), back + 0.07, ((room.width - 0.3) / all.length) * 0.9));
  of("unit").forEach((d, i, all) => add(d, spread(all.length, room.width - 0.5, i), back + 0.6));
  of("lamp").forEach((d, i, all) => {
    const row = Math.ceil(all.length / 2);
    if (all.length < 3) add(d, (i ? -1 : 1) * (room.width / 2 - 0.6), back + 1.8); // the middle is for furniture
    else add(d, spread(i < row ? row : all.length - row, room.width - 0.5, i % row), i < row ? back + 2.1 : room.depth / 2 - 0.9);
  });
  return items;
}

// furniture: [{ id, kind, room, turn }], turn: quarters of a circle
const placeFurniture = (room, furniture) => furniture.filter((piece) => piece.room === room.key && FURNITURE[piece.kind])
  .map(({ id, kind, turn = 0 }) => ({ key: id, spot: "furniture", kind, turn, x: 0, z: 0, ...turned(kind, turn) }));
const turned = (kind, turn) => {
  const [width, depth] = FURNITURE[kind];
  return turn % 2 ? { width: depth, depth: width } : { width, depth };
};

// ---- rooms of one floor

function rows(rooms, longest) {
  const total = rooms.reduce((sum, room) => sum + room.width, 0);
  const share = total / Math.ceil(total / longest); // rows of a similar length
  const found = [];
  for (const room of rooms) {
    const last = found.at(-1);
    if (!last || last.width + room.width / 2 > share * 1.05) found.push({ width: room.width, rooms: [room] });
    else {
      last.rooms.push(room);
      last.width += room.width;
    }
  }
  let front = DEPTH / 2;
  found.forEach((row) => {
    let x = snap(-row.width / 2);
    for (const room of row.rooms) {
      room.x = x + room.width / 2;
      room.z = front - room.depth / 2;
      x += room.width;
    }
    front -= Math.max(...row.rooms.map((room) => room.depth)) + CORRIDOR;
  });
}

function placeRooms(rooms, stored, longest) {
  if (!rooms.some((room) => stored[room.key])) return rows(rooms, longest);
  // Moved rooms keep their places; new ones and those that have grown go to the right of what is in the way.
  const placed = [];
  for (const room of [...rooms].sort((a, b) => Boolean(stored[b.key]) - Boolean(stored[a.key]))) {
    [room.x, room.z] = stored[room.key] || [placed[0].x, placed[0].z];
    for (let other = placed.find((p) => touching(room, p)); other; other = placed.find((p) => touching(room, p))) {
      room.x = other.x + (other.width + room.width) / 2;
    }
    placed.push(room);
  }
  return undefined;
}

const bounds = (rooms) => ({
  left: Math.min(...rooms.map((r) => r.x - r.width / 2)), right: Math.max(...rooms.map((r) => r.x + r.width / 2)),
  back: Math.min(...rooms.map((r) => r.z - r.depth / 2)), front: Math.max(...rooms.map((r) => r.z + r.depth / 2)),
});

// rooms: [{ key, label, level, devices: [{ id, type }], outside }], outside: its devices stand on the grass; aspect: width to height of the picture
export function arrange(rooms, layout = {}, aspect = 1.5) {
  const moved = { rooms: {}, items: {}, looks: {}, furniture: [], ...layout };
  const all = rooms.filter((room) => !room.outside).map((room) => {
    const look = moved.looks[room.key] || {};
    const least = roomWidth(room.devices); // the devices always have to fit
    return { ...room, look, least, width: Math.max(least, look.width || 0), depth: look.depth || DEPTH };
  });
  const longest = Math.max(14 * aspect, ...all.map((room) => room.width),
    Math.sqrt(all.reduce((sum, room) => sum + room.width, 0) * DEPTH * aspect * 1.3));
  const floors = [];
  let edge = 0; // where the previous floor ends
  for (const level of [...new Set(all.map((room) => room.level))].sort((a, b) => a - b)) {
    const own = all.filter((room) => room.level === level);
    placeRooms(own, moved.rooms, longest);
    const box = bounds(own);
    const floor = { level, rooms: own, box, y: floors.length * STEP, z: edge - box.front };
    edge = floor.z + box.back;
    floors.push(floor);
  }
  for (const room of all) {
    room.items = placeDevices(room);
    room.items.push(...placeFurniture(room, moved.furniture));
    for (const item of room.items) {
      const at = moved.items[item.key];
      if (at) [item.x, item.z] = clampItem(item, room, ...at);
    }
  }
  // the middle of the island is where the rooms are, wherever they were moved
  const left = floors.length ? Math.min(...floors.map((f) => f.box.left)) : 0;
  const right = floors.length ? Math.max(...floors.map((f) => f.box.right)) : 0;
  // On the grass in front of the house: everything without a room, and sprinklers of any room.
  const outdoors = rooms.flatMap((room) => room.devices.filter((d) => room.outside || SPOT[d.type] === "garden"));
  const inRow = Math.max(1, Math.floor(Math.max(right - left, 8) / 2.2));
  const garden = [];
  outdoors.forEach((device, i) => {
    const row = Math.floor(i / inRow);
    const [x, z] = moved.items[device.id]
      || [spread(Math.min(inRow, outdoors.length - row * inRow), Math.max(right - left, 8), i % inRow) + (left + right) / 2, 1.8 + row * 2.2];
    garden.push({ ...newItem(device), key: device.id, device, x, z });
  });
  if (!floors.length) floors.push({ level: 1, rooms: [], box: { left: 0, right: 0, back: 0, front: 0 }, y: 0, z: 0 });
  const box = { left: Math.min(left, ...garden.map((g) => g.x - 1)), right: Math.max(right, ...garden.map((g) => g.x + 1)),
    back: Math.min(edge, ...garden.map((g) => g.z - 1)), front: Math.max(0, ...garden.map((g) => g.z + 1)) };
  return { floors, garden, box, steep: floors.some((f) => f.rooms.some((r) => f.rooms.some((o) => o.z < r.z - r.depth / 2))) };
}

// ---- moving by hand: each gives { x, z, legal }

// Slightly over something else: slide beside it instead of refusing.
function nearest(at, step, free, fit = (x, z) => [x, z]) {
  for (let far = 0; far <= 1.5; far += step) {
    for (const [dx, dz] of far ? [[-far, 0], [far, 0], [0, far], [0, -far]] : [[0, 0]]) {
      const [x, z] = fit(at.x + dx, at.z + dz);
      if (free({ ...at, x, z })) return { x, z, legal: true };
    }
  }
  return { x: at.x, z: at.z, legal: false };
}

export const moveRoom = (floor, room, x, z) => nearest({ ...room, x: snap(x - room.width / 2) + room.width / 2, z: snap(z - room.depth / 2) + room.depth / 2 }, GRID,
  (at) => !floor.rooms.some((other) => other.key !== room.key && touching(at, other)));

export function moveItem(room, item, x, z) {
  const [left, back] = clampItem(item, room, snap(x, GRID / 2), snap(z, GRID / 2));
  return nearest({ ...item, x: left, z: back }, GRID / 2,
    (at) => !room.items.some((other) => other.key !== item.key && other.spot === item.spot && touching(at, other)),
    (a, b) => clampItem(item, room, a, b));
}

// Longer or shorter: the left and the back wall stay, the neighbours to the right and in front make way.
// Gives the new places of the rooms of this floor.
export function resizeRoom(floor, room, width, depth) {
  const rooms = floor.rooms.map((r) => (r.key === room.key
    ? { ...r, width, depth, x: r.x + (width - r.width) / 2, z: r.z + (depth - r.depth) / 2 } : { ...r }));
  const push = (axis, side) => {
    const settled = [rooms.find((r) => r.key === room.key)];
    for (const other of rooms.filter((r) => r.key !== room.key).sort((a, b) => a[axis] - b[axis])) {
      if (other[axis] > room[axis]) {
        for (let near = settled.find((s) => touching(s, other)); near; near = settled.find((s) => touching(s, other))) {
          other[axis] = near[axis] + (near[side] + other[side]) / 2;
        }
      }
      settled.push(other);
    }
  };
  if (width > room.width) push("x", "width");
  if (depth > room.depth) push("z", "depth");
  return Object.fromEntries(rooms.map((r) => [r.key, [r.x, r.z]]));
}

// A thing that is not in the house yet, for trying places before it is put down.
export const newItem = ({ type, furniture }) => {
  if (furniture) return { key: "", spot: "furniture", x: 0, z: 0, ...turned(furniture, 0) };
  const spot = SPOT[type];
  const [width, depth] = SIZE[spot] || [1.5, 0.3];
  return { key: "", spot, width, depth, x: 0, z: 0 };
};
export const newRoom = { key: "", width: 4, depth: DEPTH, x: 0, z: 0 };

export function moveInGarden(plan, item, x, z) {
  const { box } = plan;
  const fit = (a, b) => [snap(clamp(a, box.left - LAWN, box.right + LAWN)), snap(clamp(b, box.back - LAWN, box.front + LAWN))];
  const [left, back] = fit(x, z);
  const house = plan.floors.flatMap((floor) => floor.rooms.map((room) => ({ ...room, z: room.z + floor.z })));
  const others = plan.garden.filter((other) => other.key !== item.key);
  return nearest({ ...item, x: left, z: back }, GRID, (at) => !house.some((room) => touching(at, room)) && !others.some((other) => touching(at, other)), fit);
}
