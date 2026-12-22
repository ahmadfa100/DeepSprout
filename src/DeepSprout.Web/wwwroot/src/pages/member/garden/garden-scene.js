import * as THREE from '/assets/vendor/three/three.module.min.js';

export const groveStyles = [
  { color: '#307555', light: '#559768', turf: '#a4b879', x: -4.9, z: -3.25, shape: 'round' },
  { color: '#749c47', light: '#adc46a', turf: '#b4c47e', x: 4.9, z: -3.25, shape: 'tapered' },
  { color: '#cf816a', light: '#eca88d', turf: '#b2be78', x: -4.9, z: 3.1, shape: 'flowering' },
  { color: '#a1a135', light: '#c6bd4f', turf: '#bbc77e', x: 4.9, z: 3.1, shape: 'lobed' }
];

// The order is the planting order. Every plot starts with the same seven positions per grove.
export const plantingSites = [
  [0.05, -1.85], [-1.7, -0.92], [1.78, -0.83], [-0.8, 0.66],
  [0.96, 0.91], [-2.42, 1.88], [2.35, 1.98]
];

export const rewardSites = {
  flower: [[-0.85, -2.65], [1.05, -0.24], [-0.66, 2.09]],
  rabbit: [[0.8, -3.99], [-1.18, -0.96], [0.86, 3.27]],
  birdhouse: [[0.28, 0.95]]
};

const materials = new Map();
const ball = new THREE.IcosahedronGeometry(1, 1);
const bud = new THREE.IcosahedronGeometry(1, 0);
const petal = new THREE.SphereGeometry(1, 7, 5);
const stem = new THREE.CylinderGeometry(0.62, 1, 1, 7, 1);
const cube = new THREE.BoxGeometry(1, 1, 1);
const roof = new THREE.ConeGeometry(1, 1, 4);
const tapered = ball.clone();
const taperPoints = tapered.attributes.position;
for (let index = 0; index < taperPoints.count; index++) {
  const factor = 0.82 - taperPoints.getY(index) * 0.32;
  taperPoints.setX(index, taperPoints.getX(index) * factor);
  taperPoints.setZ(index, taperPoints.getZ(index) * factor);
}
tapered.computeVertexNormals();

function material(color) {
  if (!materials.has(color)) materials.set(color, new THREE.MeshLambertMaterial({ color, flatShading: true }));
  return materials.get(color);
}

function mesh(group, geometry, color, x, y, z, sx, sy, sz) {
  const part = new THREE.Mesh(geometry, material(color));
  part.position.set(x, y, z);
  part.scale.set(sx, sy, sz);
  group.add(part);
  return part;
}

function branch(group, from, to, radius, color = '#855b32') {
  const start = new THREE.Vector3(...from);
  const end = new THREE.Vector3(...to);
  const middle = start.clone().lerp(end, 0.5);
  const segment = mesh(group, stem, color, ...middle, radius, start.distanceTo(end), radius);
  segment.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.sub(start).normalize());
}

function leaf(group, x, y, z, size, tilt, color) {
  const shape = mesh(group, bud, color, x, y, z, size * 0.44, size, size * 0.22);
  shape.rotation.z = tilt;
  return shape;
}

function blossom(group, x, y, z, size, color, faceUp = false) {
  const flower = new THREE.Group();
  flower.position.set(x, y, z);
  if (faceUp) flower.rotation.x = -Math.PI / 2;
  group.add(flower);
  for (let index = 0; index < 5; index++) {
    const angle = index * Math.PI * 2 / 5;
    const lobe = mesh(flower, petal, color, Math.sin(angle) * size * 0.7,
      Math.cos(angle) * size * 0.7, 0, size * 0.39, size * 0.54, size * 0.22);
    lobe.rotation.z = -angle;
  }
  mesh(flower, bud, '#edb84d', 0, 0, size * 0.16, size * 0.32, size * 0.32, size * 0.24);
  return flower;
}

function practiceTree(style, stage, fraction, index) {
  const tree = new THREE.Group();
  if (stage === 1) {
    branch(tree, [0, 0, 0], [0, 0.37, 0], 0.04, '#74813d');
    leaf(tree, -0.13, 0.35, 0, 0.24, 0.95, style.color);
    leaf(tree, 0.14, 0.43, 0, 0.25, -0.75, style.light);
    return tree;
  }

  branch(tree, [0, 0, 0], [0.04, 1.30, 0], 0.165);
  branch(tree, [0, 0.53, 0], [-0.4, 1.13, 0.04], 0.095);
  branch(tree, [0, 0.58, 0], [0.38, 1.18, -0.10], 0.092);
  for (let root = 0; root < 4; root++) {
    const angle = root * Math.PI / 2 + 0.48;
    branch(tree, [0, 0.15, 0], [Math.cos(angle) * 0.29, 0.025, Math.sin(angle) * 0.27], 0.075);
  }

  const isTapered = style.shape === 'tapered';
  const isCoral = style.shape === 'flowering';
  const isGolden = style.shape === 'lobed';
  const crownY = isTapered ? 1.61 : 1.52;
  const crown = mesh(tree, isTapered ? tapered : ball, style.color, 0, crownY, 0,
    isTapered ? 0.91 : 0.78, isTapered ? 1 : isCoral ? 0.71 : 0.78, 0.69);
  crown.rotation.y = index * 1.19;
  const canopies = [crown];
  if (isGolden) {
    canopies.push(mesh(tree, ball, style.light, -0.29, 1.53, 0.17, 0.52, 0.54, 0.51));
    canopies.push(mesh(tree, ball, style.color, 0.39, 1.68, -0.06, 0.47, 0.54, 0.49));
  }
  if (isCoral) canopies.push(mesh(tree, ball, style.light, -0.17, 1.78, 0.06, 0.59, 0.48, 0.55));

  const marks = isTapered
    ? [[-0.27, 1.24], [0.27, 1.45], [-0.15, 1.74], [0.12, 2.06], [-0.26, 2.12]]
    : [[-0.43, 1.45], [0.29, 1.49], [-0.16, 1.77], [0.46, 1.88], [0.03, 2.10]];
  tree.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  const towardCanopy = new THREE.Vector3(0, 0, -1);
  marks.slice(stage === 2 ? 2 : 0).forEach(([x, y], mark) => {
    ray.set(new THREE.Vector3(x, y, 3), towardCanopy);
    const surface = ray.intersectObjects(canopies, false)[0];
    if (!surface) return;
    const z = surface.point.z + 0.035;
    if (isCoral || isGolden) {
      const flower = blossom(tree, x, y, z, 0.124 + mark % 2 * 0.021,
        isCoral ? '#ffe5cb' : '#fff1a0');
      flower.rotation.set(-0.25 - Math.max(0, y - 1.55) * 0.98, x * 0.65, mark * 0.82);
    } else {
      const cluster = new THREE.Group();
      cluster.position.set(x, y, z);
      cluster.rotation.set(-0.28 - Math.max(0, y - 1.55) * 0.82, x * 0.82, 0);
      tree.add(cluster);
      leaf(cluster, -0.061, 0, 0, 0.137, 0.63, '#efe29b');
      leaf(cluster, 0.066, 0.022, 0, 0.149, -0.66, '#fff2b6');
    }
  });

  const variation = [0.88, 1, 0.88, 0.96, 0.86, 0.93, 0.84][index % plantingSites.length];
  tree.scale.setScalar((stage === 2 ? 0.50 + fraction * 0.12 : stage === 3 ? 0.72 + fraction * 0.17 : 1) * variation);
  return tree;
}

function flowerReward(index) {
  const group = new THREE.Group();
  const color = ['#e6c1d9', '#fff0ab', '#e8bccf'][index];
  for (let leafIndex = 0; leafIndex < 7; leafIndex++) {
    const angle = leafIndex / 7 * Math.PI * 2;
    const foliage = leaf(group, Math.sin(angle) * 0.22, 0.15, Math.cos(angle) * 0.19,
      0.25, -0.87, leafIndex % 2 ? '#7d9b4d' : '#62893e');
    foliage.rotation.y = angle + Math.PI / 2;
  }
  for (let flowerIndex = 0; flowerIndex < 7; flowerIndex++) {
    const angle = flowerIndex / 6 * Math.PI * 2;
    const center = flowerIndex === 6;
    const x = center ? 0 : Math.cos(angle) * 0.29;
    const z = center ? 0 : Math.sin(angle) * 0.24;
    const y = center ? 0.54 : 0.36 + (flowerIndex % 2) * 0.08;
    branch(group, [0, 0, 0], [x, y, z], 0.022, '#62893e');
    blossom(group, x, y, z, center ? 0.15 : 0.12, color, true);
  }
  group.scale.setScalar(1.42 + index * 0.10);
  return group;
}

function rabbitReward(index) {
  const rabbit = new THREE.Group();
  const coat = '#fff0d8';
  const white = '#fff7e6';
  mesh(rabbit, ball, coat, 0, 0.31, -0.15, 0.30, 0.34, 0.37);
  mesh(rabbit, ball, white, 0, 0.53, 0.15, 0.245, 0.245, 0.25);
  mesh(rabbit, ball, white, 0, 0.44, 0.33, 0.18, 0.113, 0.10);
  mesh(rabbit, bud, '#c78676', 0, 0.49, 0.42, 0.054, 0.031, 0.025);
  mesh(rabbit, ball, white, 0, 0.26, -0.52, 0.126, 0.122, 0.123);
  for (const side of [-1, 1]) {
    mesh(rabbit, ball, coat, side * 0.225, 0.15, -0.11, 0.16, 0.15, 0.22);
    mesh(rabbit, ball, white, side * 0.12, 0.075, 0.21, 0.088, 0.074, 0.17);
    mesh(rabbit, petal, '#37382c', side * 0.179, 0.557, 0.307, 0.039, 0.043, 0.032);
    mesh(rabbit, bud, '#fff8ef', side * 0.18 - 0.009, 0.569, 0.333, 0.013, 0.013, 0.011);
    const angle = -side * 0.26 + 0.11;
    mesh(rabbit, ball, coat, side * 0.128, 0.93, 0.08, 0.087, 0.285, 0.072).rotation.z = angle;
    mesh(rabbit, ball, '#e4aa9f', side * 0.131, 0.936, 0.133, 0.051, 0.225, 0.037).rotation.z = angle;
  }
  rabbit.rotation.y = [0.25, 0.64, -0.45][index];
  rabbit.scale.setScalar(1.13);
  return rabbit;
}

function birdhouseReward() {
  const house = new THREE.Group();
  mesh(house, stem, '#855b32', 0, 0.40, 0, 0.072, 0.80, 0.073);
  mesh(house, cube, '#d4a06b', 0, 0.88, 0, 0.50, 0.42, 0.40);
  mesh(house, roof, '#805034', 0, 1.17, 0, 0.43, 0.36, 0.43).rotation.y = Math.PI / 4;
  mesh(house, petal, '#60422e', 0, 0.93, 0.204, 0.086, 0.093, 0.014);
  mesh(house, cube, '#aa7447', 0, 0.80, 0.24, 0.052, 0.038, 0.19);
  return house;
}

function islandShape() {
  const shape = new THREE.Shape();
  shape.moveTo(-6.45, 6.45);
  shape.quadraticCurveTo(-7.22, 6.54, -7.72, 5.83);
  shape.lineTo(-8.57, 4.65);
  shape.quadraticCurveTo(-8.93, 4.16, -8.87, 3.34);
  shape.lineTo(-8.31, -3.93);
  shape.quadraticCurveTo(-8.25, -4.80, -7.35, -5.34);
  shape.lineTo(-5.64, -6.53);
  shape.quadraticCurveTo(-5.13, -6.83, -4.36, -6.68);
  shape.quadraticCurveTo(-2.42, -6.35, -0.64, -5.74);
  shape.quadraticCurveTo(0, -5.48, 0.66, -5.75);
  shape.quadraticCurveTo(2.75, -6.52, 4.77, -6.71);
  shape.quadraticCurveTo(5.28, -6.79, 5.92, -6.40);
  shape.lineTo(7.67, -5.22);
  shape.quadraticCurveTo(8.32, -4.71, 8.38, -3.85);
  shape.lineTo(8.92, 3.42);
  shape.quadraticCurveTo(8.99, 4.22, 8.54, 4.75);
  shape.lineTo(7.59, 5.96);
  shape.quadraticCurveTo(7.19, 6.51, 6.40, 6.43);
  shape.quadraticCurveTo(4.98, 6.42, 1.91, 5.81);
  shape.quadraticCurveTo(0.16, 5.46, -1.63, 5.82);
  shape.quadraticCurveTo(-4.04, 6.38, -6.45, 6.45);
  return shape;
}

function landGeometry(shape, depth) {
  const geometry = depth
    ? new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: 0.13, bevelThickness: 0.09, bevelSegments: 3, curveSegments: 14 })
    : new THREE.ShapeGeometry(shape, 18);
  // Lie the shape flat, with its surface facing up.
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

function turfTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(103, 99, 16, 123, 115, 174);
  gradient.addColorStop(0, '#ffffff');
  gradient.addColorStop(0.68, '#f5f5f5');
  gradient.addColorStop(1, '#dddddd');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 256, 256);
  const pixels = context.getImageData(0, 0, 256, 256);
  let seed = 41;
  for (let index = 0; index < pixels.data.length; index += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const grain = (seed >>> 28) - 8;
    const shade = pixels.data[index] + grain;
    pixels.data[index] = pixels.data[index + 1] = pixels.data[index + 2] = shade;
  }
  context.putImageData(pixels, 0, 0);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.repeat.set(1 / 18, 1 / 14);
  map.offset.set(0.5, 0.5);
  return map;
}

function meadow(scene) {
  const turf = turfTexture();
  const island = islandShape();
  const soil = landGeometry(island, 0.55);
  mesh(scene, soil, '#a17146', 0, -0.80, 0, 1, 1, 1);
  mesh(scene, landGeometry(island, 0.09), '#9db359', 0, -0.23, 0, 1.005, 1, 1.005);
  const grass = mesh(scene, landGeometry(island), '#afc573', 0, -0.024, 0, 1, 1, 1);
  grass.material = new THREE.MeshLambertMaterial({ color: '#afc573', map: turf });

  groveStyles.forEach((style, index) => {
    const shape = new THREE.Shape();
    shape.moveTo(-2.81, -0.63);
    shape.bezierCurveTo(-3.45, 0.50, -2.66, 2.47, -0.83, 2.54);
    shape.bezierCurveTo(0.86, 2.62, 2.74, 2.27, 2.91, 0.84);
    shape.bezierCurveTo(3.16, -0.53, 2.87, -1.94, 1.33, -2.35);
    shape.bezierCurveTo(-0.12, -2.8, -2.02, -1.99, -2.81, -0.63);
    const patch = mesh(scene, landGeometry(shape), style.turf, style.x, -0.014, style.z, 1.02, 1, 1.02);
    patch.rotation.y = [0.10, -0.08, -0.16, 0.14][index];
    const uv = patch.geometry.attributes.uv;
    for (let vertex = 0; vertex < uv.count; vertex++) {
      uv.setXY(vertex, uv.getX(vertex) + style.x, uv.getY(vertex) - style.z);
    }
    patch.material = new THREE.MeshLambertMaterial({ color: style.turf, map: turf });
  });
}

function batchModel(model) {
  model.updateMatrixWorld(true);
  const batches = new Map();
  model.traverse(part => {
    if (!part.isMesh) return;
    const key = part.geometry.id + ':' + part.material.id;
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key).push(part);
  });
  const group = new THREE.Group();
  for (const parts of batches.values()) {
    const [{ geometry, material, matrixWorld }] = parts;
    if (parts.length === 1) {
      const single = new THREE.Mesh(geometry, material);
      single.matrixAutoUpdate = false;
      single.matrix.copy(matrixWorld);
      group.add(single);
    } else {
      const instances = new THREE.InstancedMesh(geometry, material, parts.length);
      parts.forEach((part, index) => instances.setMatrixAt(index, part.matrixWorld));
      instances.instanceMatrix.needsUpdate = true;
      group.add(instances);
    }
  }
  return group;
}

function shadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(48, 48, 1, 48, 48, 48);
  gradient.addColorStop(0, 'rgba(61, 66, 30, .39)');
  gradient.addColorStop(0.43, 'rgba(61, 66, 30, .23)');
  gradient.addColorStop(1, 'rgba(61, 66, 30, 0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 96, 96);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createGardenScene(canvas, onProject) {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!context) return null;
  const renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-10, 10, 7, -7, 0.1, 80);
  camera.position.set(0.7, 20, 15.8);
  camera.lookAt(0, 0.23, 0);
  camera.updateMatrixWorld();
  scene.add(new THREE.HemisphereLight('#fffae8', '#9ea77a', 2.05));
  const light = new THREE.DirectionalLight('#fff1d6', 2.25);
  light.position.set(-5, 11, 5);
  scene.add(light);
  const pool = new THREE.Group();
  scene.add(pool);
  const shadowMaterial = new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, toneMapped: false });
  const shadowPlane = new THREE.PlaneGeometry(1, 1);
  const islandShadow = new THREE.Mesh(shadowPlane, shadowMaterial);
  islandShadow.rotation.x = -Math.PI / 2;
  islandShadow.position.set(0.25, -0.94, 0.52);
  islandShadow.scale.set(24, 19, 1);
  scene.add(islandShadow);
  meadow(scene);

  const ring = new THREE.Mesh(new THREE.RingGeometry(0.91, 1, 40), new THREE.MeshBasicMaterial({
    color: '#fcf7d7', transparent: true, opacity: 0.92, side: THREE.DoubleSide
  }));
  ring.rotation.x = -Math.PI / 2;
  ring.visible = false;
  scene.add(ring);

  let objects = [];
  let frame;
  let width = 0;
  let height = 0;

  function render() {
    if (width && height) renderer.render(scene, camera);
  }

  function project() {
    const placements = objects.map(({ item, size }) => {
      const top = new THREE.Vector3(item.x, size.y, item.z).project(camera);
      const base = new THREE.Vector3(item.x, 0, item.z).project(camera);
      const right = new THREE.Vector3(item.x + size.x / 2, size.y / 2, item.z).project(camera);
      const left = new THREE.Vector3(item.x - size.x / 2, size.y / 2, item.z).project(camera);
      return {
        key: item.key,
        x: (base.x + 1) * width / 2,
        y: (1 - (top.y + base.y) / 2) * height / 2,
        width: Math.abs(right.x - left.x) * width / 2,
        height: Math.abs(top.y - base.y) * height / 2,
        depth: Math.round((1 - base.y) * 100)
      };
    });
    onProject(placements);
  }

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = Math.min(width / 19.55, height / 12.55);
    camera.left = -width / scale / 2;
    camera.right = -camera.left;
    camera.top = height / scale / 2;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    project();
    render();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  canvas.addEventListener('webglcontextrestored', resize);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopEntrance(); });

  function stopEntrance() {
    cancelAnimationFrame(frame);
    objects.forEach(({ group }) => group.scale.setScalar(1));
    render();
  }

  function playEntrance(changed) {
    stopEntrance();
    const animated = changed ? objects.filter(({ item }) => changed.has(item.key)) : objects;
    if (!animated.length) return;
    const start = performance.now();
    function animate(now) {
      let complete = true;
      animated.forEach(({ group }, index) => {
        const progress = Math.min(1, Math.max(0, (now - start - index * 18) / 570));
        group.scale.setScalar(0.02 + 0.98 * (1 - (1 - progress) ** 3));
        if (progress < 1) complete = false;
      });
      render();
      if (!complete) frame = requestAnimationFrame(animate);
    }
    frame = requestAnimationFrame(animate);
  }

  function select(key) {
    const chosen = objects.find(({ item }) => item.key === key);
    ring.visible = Boolean(chosen);
    if (chosen) {
      ring.position.set(chosen.item.x, 0.006, chosen.item.z);
      ring.scale.setScalar(Math.max(0.39, chosen.size.x * 0.61));
    }
    render();
  }

  function show(items) {
    stopEntrance();
    objects.forEach(({ group }) => group.traverse(part => { if (part.isInstancedMesh) part.dispose(); }));
    pool.clear();
    objects = items.map(item => {
      const model = item.kind === 'tree' ? practiceTree(item.style, item.stage, item.fraction, item.number)
        : item.kind === 'flower' ? flowerReward(item.index)
        : item.kind === 'rabbit' ? rabbitReward(item.index) : birdhouseReward();
      const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
      const group = batchModel(model);
      const contact = new THREE.Mesh(shadowPlane, shadowMaterial);
      contact.position.set(item.x + size.y * 0.11, 0.001, item.z - size.y * 0.08);
      contact.rotation.x = -Math.PI / 2;
      contact.scale.set(Math.max(0.66, size.x * 1.45), Math.max(0.63, size.z * 1.40), 1);
      pool.add(contact);
      group.position.set(item.x, 0, item.z);
      pool.add(group);
      return { item, group, size };
    });
    ring.visible = false;
    resize();
  }

  return { show, playEntrance, stopEntrance, select };
}
