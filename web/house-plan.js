// Where everything in the house stands. Only numbers, no drawing, so it is easy to test.
// Rooms have x, z of their middle on their floor; things have x, z from the middle of their room.
// layout: { rooms: { key: [x, z] }, items: { key: [x, z] } }, what the user moved by hand.

export const GRID = 0.5;
export const DEPTH = 5; // of a room
export const STEP = 2.1; // how much higher every next floor stands when all are shown
export const WINDOW = { width: 1.2, bottom: 0.85, height: 1.35 };
const CORRIDOR = 2; // between two rows of one floor, so that walls do not hide what is behind them
const LAWN = 2.5; // how far from the house a thing in the garden may stand

export const SPOT = { output: "lamp", dimmer: "lamp", rgb: "strip", roller: "window", heating: "unit", climate: "unit",
  recuperator: "unit", input: "unit", watering: "garden" };
const SIZE = { lamp: [0.8, 0.8], unit: [1, 0.7], window: [WINDOW.width + 0.1, 0.4], garden: [2, 2] };

// Furniture by the name of a room: [kind, width, depth, wanted place across from -1 to 1, wanted place in depth].
const FURNITURE = {
  living: [["sofa", 2, 0.9, 0, 0.65], ["table", 1, 0.6, 0, 0.1], ["plant", 0.5, 0.5, -1, -0.3]],
  kitchen: [["counter", 2.2, 0.7, -1, 0], ["dining", 1.5, 1.5, 0.4, 0.5]],
  bath: [["tub", 1.8, 0.8, -1, 0.6], ["basin", 0.6, 0.5, 1, 0.2]],
  bed: [["bed", 1.7, 2.1, 0, 0.35], ["plant", 0.5, 0.5, 1, 0.8]],
  office: [["desk", 1.5, 1.3, 0, 0.3], ["plant", 0.5, 0.5, 1, 0.8]],
  garage: [["car", 1.8, 3.4, 0, 0.6]],
  hall: [["plant", 0.5, 0.5, 1, 0.8]],
  other: [["armchair", 0.9, 0.9, -0.5, 0.5], ["plant", 0.5, 0.5, 1, 0.8]],
};
const NAMES = [["bath", /łazien|lazien|toalet|\bwc\b|praln/], ["kitchen", /kuch|jadaln/], ["living", /salon|dzienn/],
  ["bed", /sypialn|dzieci|gościn/], ["office", /biur|gabinet/], ["garage", /garaż|garaz/],
  ["hall", /\bhol\b|hall|koryt|przedpok|wiatrołap|schod/]];
export const roomKind = (label) => (NAMES.find(([, name]) => name.test(label.toLowerCase())) || ["other"])[0];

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
    : clamp(z, -(DEPTH - item.depth) / 2 + 0.1, (DEPTH - item.depth) / 2 - 0.1),
];

function placeDevices(room) {
  const back = -DEPTH / 2;
  const of = (spot) => room.devices.filter((d) => SPOT[d.type] === spot);
  const items = [];
  const add = (device, x, z, width = SIZE[SPOT[device.type]][0]) => items.push({
    key: device.id, spot: SPOT[device.type], device, x, z, width, depth: (SIZE[SPOT[device.type]] || [0, 0.3])[1] });
  of("window").forEach((d, i, all) => add(d, spread(all.length, room.width, i), back));
  of("strip").forEach((d, i, all) => add(d, spread(all.length, room.width - 0.3, i), back + 0.07, ((room.width - 0.3) / all.length) * 0.9));
  of("unit").forEach((d, i, all) => add(d, spread(all.length, room.width - 0.5, i), back + 0.6));
  of("lamp").forEach((d, i, all) => {
    const row = Math.ceil(all.length / 2);
    if (all.length < 3) add(d, (i ? -1 : 1) * (room.width / 2 - 0.6), -0.7); // the middle is for furniture
    else add(d, spread(i < row ? row : all.length - row, room.width - 0.5, i % row), i < row ? -0.4 : 1.6);
  });
  return items;
}

// Furniture takes only what the devices leave free; a crowded room gets none.
function furnish(room, taken) {
  const placed = taken.filter((item) => item.spot === "lamp" || item.spot === "unit");
  return FURNITURE[room.kind].flatMap(([kind, width, depth, across, along]) => {
    const item = { key: `${room.key}/${kind}`, spot: "furniture", kind, width, depth };
    const best = [across, across / 2, 0, -across / 2, -across].flatMap((a) => [along, 0.4, 0, 0.9].map((b) => {
      const [x, z] = clampItem(item, room, (a * room.width) / 2, (b * DEPTH) / 2);
      return { ...item, x, z };
    })).find((spot) => !placed.some((other) => touching(spot, other)));
    if (!best) return [];
    placed.push(best);
    return [best];
  });
}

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
  found.forEach((row, index) => {
    let x = snap(-row.width / 2);
    for (const room of row.rooms) {
      room.x = x + room.width / 2;
      room.z = -index * (DEPTH + CORRIDOR);
      x += room.width;
    }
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
  back: Math.min(...rooms.map((r) => r.z - DEPTH / 2)), front: Math.max(...rooms.map((r) => r.z + DEPTH / 2)),
});

// rooms: [{ key, label, level, devices: [{ id, type }], outside }], outside: only its devices count, there are no walls; aspect: width to height of the picture
export function arrange(rooms, layout = {}, aspect = 1.5) {
  const moved = { rooms: {}, items: {}, ...layout };
  const all = rooms.filter((room) => !room.outside).map((room, index) => ({ ...room, index, kind: roomKind(room.label), depth: DEPTH, width: roomWidth(room.devices) }));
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
    room.items.push(...furnish(room, room.items));
    for (const item of room.items) {
      const at = moved.items[item.key];
      if (at) [item.x, item.z] = clampItem(item, room, ...at);
    }
  }
  const left = Math.min(0, ...floors.map((f) => f.box.left));
  const right = Math.max(0, ...floors.map((f) => f.box.right));
  const sprinklers = rooms.flatMap((room) => room.devices.filter((d) => SPOT[d.type] === "garden"));
  const garden = sprinklers.map((device, i) => {
    const [x, z] = moved.items[device.id] || [spread(sprinklers.length, Math.max(right - left, sprinklers.length * 2.6), i) + (left + right) / 2, 1.8];
    return { key: device.id, spot: "garden", device, x, z, width: 2, depth: 2 };
  });
  if (!floors.length) floors.push({ level: 1, rooms: [], box: { left: 0, right: 0, back: 0, front: 0 }, y: 0, z: 0 });
  const box = { left: Math.min(left, ...garden.map((g) => g.x - 1)), right: Math.max(right, ...garden.map((g) => g.x + 1)),
    back: Math.min(edge, ...garden.map((g) => g.z - 1)), front: Math.max(0, ...garden.map((g) => g.z + 1)) };
  return { floors, garden, box, steep: floors.some((f) => f.rooms.some((r) => f.rooms.some((o) => o.z < r.z - DEPTH / 2))) };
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

export const moveRoom = (floor, room, x, z) => nearest({ ...room, x: snap(x - room.width / 2) + room.width / 2, z: snap(z) }, GRID,
  (at) => !floor.rooms.some((other) => other.key !== room.key && touching(at, other)));

export function moveItem(room, item, x, z) {
  const [left, back] = clampItem(item, room, snap(x, GRID / 2), snap(z, GRID / 2));
  return nearest({ ...item, x: left, z: back }, GRID / 2,
    (at) => !room.items.some((other) => other.key !== item.key && other.spot === item.spot && touching(at, other)),
    (a, b) => clampItem(item, room, a, b));
}

// A thing that is not in the house yet, for trying places before it is put down.
export const newItem = (type) => {
  const spot = SPOT[type];
  const [width, depth] = SIZE[spot] || [1.5, 0.3];
  return { key: "", spot, width, depth, x: 0, z: spot === "window" ? -DEPTH / 2 : -DEPTH / 2 + 0.07 };
};
export const newRoom = { key: "", width: 4, depth: DEPTH, x: 0, z: 0 };

export function moveInGarden(plan, item, x, z) {
  const { box } = plan;
  const at = { ...item, x: snap(clamp(x, box.left - LAWN, box.right + LAWN)), z: snap(clamp(z, box.back - LAWN, box.front + LAWN)) };
  const house = plan.floors.flatMap((floor) => floor.rooms.map((room) => ({ ...room, z: room.z + floor.z })));
  return { x: at.x, z: at.z, legal: !house.some((room) => touching(at, room)) };
}
