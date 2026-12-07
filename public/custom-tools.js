const $ = (selector) => document.querySelector(selector);
const treeDialog = $('#treeGeneratorDialog');
const blockDialog = $('#customBlockDialog');
const treeForm = $('#treeGeneratorForm');
const blockForm = $('#customBlockForm');
const libraryList = $('#customBlockLibrary');
const treeStatus = $('#treeStatus');
const importStatus = $('#importStatus');
const libraryStatus = $('#libraryStatus');
const importButton = $('#importCustomBlock');
const treeButton = $('#generateTree');
let builder = null;
// GitHub Pages is a static host; persisted custom-block uploads need Hatchable's API.
const customBlockApiAvailable = !/\.github\.io$/i.test(location.hostname);
const customBlockApiUrl = "/api/custom-blocks";
const replaceTextureInput = $('#replaceCustomBlockTexture');
const OFFLINE_DB_NAME = 'bedrock-voxel-builder-local';
const OFFLINE_DB_VERSION = 1;
let offlineDbPromise = null;
let blockAwaitingTextureReplacement = null;
const localBlockCache = new Map();
const textureObjectUrls = new Map();
let quickImportTimer = null;
let importInProgress = false;

function openOfflineDb() {
  if (offlineDbPromise) return offlineDbPromise;
  offlineDbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('This browser does not support offline custom-block storage.'));
      return;
    }
    const request = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('customBlocks')) {
        db.createObjectStore('customBlocks', { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Local block storage could not be opened.'));
  });
  return offlineDbPromise;
}
async function listLocalBlocks() {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction('customBlocks', 'readonly').objectStore('customBlocks').getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error('Local blocks could not be read.'));
  });
}
async function getLocalBlock(id) {
  if (localBlockCache.has(id)) return localBlockCache.get(id);
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction('customBlocks', 'readonly').objectStore('customBlocks').get(id);
    request.onsuccess = () => {
      if (request.result) localBlockCache.set(id, request.result);
      resolve(request.result || null);
    };
    request.onerror = () => reject(request.error || new Error('The local block could not be read.'));
  });
}
async function saveLocalBlock(record) {
  localBlockCache.set(record.id, record);
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('customBlocks', 'readwrite');
    transaction.objectStore('customBlocks').put(record);
    transaction.oncomplete = () => resolve(record);
    transaction.onerror = () => reject(transaction.error || new Error('The block could not be saved on this device.'));
    transaction.onabort = () => reject(transaction.error || new Error('The block save was interrupted.'));
  });
}
async function deleteLocalBlock(id) {
  localBlockCache.delete(id);
  for (const [key, value] of textureObjectUrls.entries()) {
    if (key.startsWith(id + ':')) {
      URL.revokeObjectURL(value.url);
      textureObjectUrls.delete(key);
    }
  }
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('customBlocks', 'readwrite');
    transaction.objectStore('customBlocks').delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('The local block could not be deleted.'));
  });
}
function localClientBlock(record) {
  const textureUrls = { ...(record.remoteUrls || {}) };
  for (const [face, blob] of Object.entries(record.textures || {})) {
    if (!(blob instanceof Blob)) continue;
    const key = record.id + ':' + face;
    const previous = textureObjectUrls.get(key);
    let url;
    if (previous?.blob === blob) {
      url = previous.url;
    } else {
      if (previous?.url) URL.revokeObjectURL(previous.url);
      url = URL.createObjectURL(blob);
      textureObjectUrls.set(key, { blob, url });
    }
    textureUrls[face] = url;
  }
  return {
    id: record.id,
    name: record.name,
    model: record.model,
    textureUrls,
    renderMode: record.renderMode || 'cutout',
    updatedAt: record.updatedAt || record.serverUpdatedAt || null
  };
}
function fileExtension(blob) {
  const type = String(blob?.type || '').toLowerCase();
  return type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : 'png';
}
function fileForFace(record, face) {
  return record.textures?.[face] || null;
}
async function syncLocalBlock(record) {
  if (!customBlockApiAvailable || !navigator.onLine) {
    throw new Error('This block is saved on this device and will sync when the app is online.');
  }
  const formData = new FormData();
  formData.append('blockId', record.id);
  if (record.pendingAction === 'replace-texture') {
    const texture = fileForFace(record, '*');
    if (!texture) throw new Error('The replacement texture is missing from local storage.');
    formData.append('action', 'replace-texture');
    formData.append('textures', texture, 'all.' + fileExtension(texture));
  } else {
    formData.append('action', 'upsert');
    formData.append('blockName', record.name);
    formData.append('renderMode', record.renderMode || 'cutout');
    formData.append('model', new Blob([JSON.stringify(record.model)], { type: 'application/json' }), 'custom-model.geo.json');
    for (const [face, texture] of Object.entries(record.textures || {})) {
      if (!(texture instanceof Blob)) continue;
      const filename = (face === '*' ? 'all' : face) + '.' + fileExtension(texture);
      formData.append('textures', texture, filename);
    }
  }
  const response = await fetch(customBlockApiUrl, { method: 'POST', body: formData });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'The block could not be synced to the online library.');
  record.remoteUrls = payload.block?.textureUrls || record.remoteUrls || {};
  record.serverUpdatedAt = payload.block?.updatedAt || new Date().toISOString();
  record.updatedAt = record.serverUpdatedAt;
  record.pendingSync = false;
  record.pendingAction = null;
  await saveLocalBlock(record);
  return payload.block;
}
async function cacheRemoteBlockTextures(block, existingRecord) {
  const textureUrls = block.textureUrls || {};
  const textures = {};
  for (const [face, url] of Object.entries(textureUrls)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Could not save the ' + face + ' texture for offline use.');
    textures[face] = await response.blob();
  }
  const record = {
    ...(existingRecord || {}),
    id: block.id,
    name: block.name,
    model: block.model,
    renderMode: block.renderMode || 'cutout',
    remoteUrls: textureUrls,
    textures,
    updatedAt: block.updatedAt || new Date().toISOString(),
    serverUpdatedAt: block.updatedAt || null,
    pendingSync: false,
    pendingAction: null
  };
  await saveLocalBlock(record);
  return record;
}
async function ensureBlockCached(block) {
  let record = await getLocalBlock(block.id);
  if (!record || record.serverUpdatedAt !== block.updatedAt && !record.pendingSync) {
    record = {
      ...(record || {}),
      id: block.id,
      name: block.name,
      model: block.model,
      renderMode: block.renderMode || 'cutout',
      remoteUrls: block.textureUrls || {},
      textures: {},
      updatedAt: block.updatedAt || new Date().toISOString(),
      serverUpdatedAt: block.updatedAt || null,
      pendingSync: false,
      pendingAction: null
    };
  }
  if (!Object.keys(record.textures || {}).length) {
    if (!Object.keys(record.remoteUrls || {}).length) throw new Error('This block has no texture data saved on this device yet.');
    record = await cacheRemoteBlockTextures(block, record);
  } else {
    record.remoteUrls = block.textureUrls || record.remoteUrls || {};
    await saveLocalBlock(record);
  }
  const hydrated = localClientBlock(record);
  registerLibraryBlock(hydrated);
  return hydrated;
}

const treePresets = {
  oak: { log: 'oak_log', leaves: 'oak_leaves', style: 'round', label: 'Oak' },
  spruce: { log: 'spruce_log', leaves: 'spruce_leaves', style: 'conical', label: 'Spruce' },
  birch: { log: 'birch_log', leaves: 'birch_leaves', style: 'round', label: 'Birch' },
  jungle: { log: 'jungle_log', leaves: 'jungle_leaves', style: 'broad', label: 'Jungle' },
  acacia: { log: 'acacia_log', leaves: 'acacia_leaves', style: 'umbrella', label: 'Acacia' },
  dark_oak: { log: 'dark_oak_log', leaves: 'dark_oak_leaves', style: 'broad', label: 'Dark oak' },
  cherry: { log: 'cherry_log', leaves: 'cherry_leaves', style: 'round', label: 'Cherry' },
  mangrove: { log: 'mangrove_log', leaves: 'mangrove_leaves', style: 'broad', label: 'Mangrove' },
  pale_oak: { log: 'pale_oak_log', leaves: 'pale_oak_leaves', style: 'round', label: 'Pale oak' }
};

const vanillaModelAssets = {
  "minecraft:geometry.shelf_mushroom_large": "./data/models/shelf_mushroom_large.geo.json",
  "minecraft:geometry.shelf_mushroom_small": "./data/models/shelf_mushroom_small.geo.json",
  "minecraft:geometry.straw_bed_foot": "./data/models/straw_bed_foot.geo.json",
  "minecraft:geometry.straw_bed_head": "./data/models/straw_bed_head.geo.json"
};
const vanillaModelDescriptions = {
  "minecraft:geometry.full_block": "Full 16×16×16 cube. The current Bedrock Wiki lists this as the preferred full-block model.",
  "minecraft:geometry.cross": "Two intersecting planes for crossed plant-style models. The Wiki notes that ambient occlusion and face dimming should be disabled for this model.",
  "minecraft:geometry.shelf_mushroom_large": "The authored large mushroom-shelf geometry from the builder's included Bedrock model reference.",
  "minecraft:geometry.shelf_mushroom_small": "The authored small mushroom-shelf geometry from the builder's included Bedrock model reference.",
  "minecraft:geometry.straw_bed_foot": "The vanilla straw-bed foot-piece geometry.",
  "minecraft:geometry.straw_bed_head": "The vanilla straw-bed head-piece geometry.",
  "minecraft:geometry.full_block_v1": "Legacy full-block geometry. Deprecated by the Bedrock Wiki; use minecraft:geometry.full_block for new blocks."
};
let vanillaVoxelShapeRows = [];

function setMessage(node, message, error = false) {
  node.textContent = message;
  node.classList.toggle('error', error);
}
function waitForBuilder() {
  if (window.BedrockBuilder?.ready) {
    builder = window.BedrockBuilder;
    return Promise.resolve(builder);
  }
  return new Promise((resolve) => {
    window.addEventListener('bv:builder-ready', () => {
      builder = window.BedrockBuilder;
      resolve(builder);
    }, { once: true });
  });
}
function openTreeDialog() {
  if (!treeDialog.open) treeDialog.showModal();
  loadCustomLibrary();
}
function openBlockDialog() {
  if (!blockDialog.open) blockDialog.showModal();
  loadCustomLibrary();
}
function closeTreeDialog() {
  if (treeDialog.open) treeDialog.close();
}
function closeBlockDialog() {
  if (blockDialog.open) blockDialog.close();
}
$('#openTreeGenerator').addEventListener('click', openTreeDialog);
$('#closeTreeGenerator').addEventListener('click', closeTreeDialog);
$('#openCustomBlockImporter').addEventListener('click', openBlockDialog);
$('#closeCustomBlockImporter').addEventListener('click', closeBlockDialog);
treeDialog.addEventListener('click', (event) => {
  if (event.target === treeDialog) closeTreeDialog();
});
blockDialog.addEventListener('click', (event) => {
  if (event.target === blockDialog) closeBlockDialog();
});
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  closeTreeDialog();
  closeBlockDialog();
});

function updateRangeLabels() {
  document.querySelectorAll('[data-range-output]').forEach((output) => {
    const input = document.getElementById(output.dataset.rangeOutput);
    output.value = input.value;
    output.textContent = input.value;
  });
}
treeForm.querySelectorAll('input[type="range"]').forEach((input) => {
  input.addEventListener('input', updateRangeLabels);
});
updateRangeLabels();

let previousTreeSpecies = 'oak';
function refreshTreeBlockOptions(preferred = {}) {
  if (!builder?.getBlockOptions) return;
  const options = builder.getBlockOptions();
  const customBlocks = options.filter((entry) => entry.custom)
    .sort((a, b) => a.name.localeCompare(b.name));
  const vanillaBlocks = options.filter((entry) => !entry.custom)
    .sort((a, b) => a.name.localeCompare(b.name));
  const preset = treePresets[$('#treeSpecies').value] || treePresets.oak;

  const fields = [
    { select: $('#treeTrunkBlock'), key: 'trunk', fallback: preset.log },
    { select: $('#treeLeavesBlock'), key: 'leaves', fallback: preset.leaves }
  ];
  for (const field of fields) {
    const current = preferred[field.key] !== undefined
      ? preferred[field.key]
      : field.select.value;
    const available = new Set(options.map((entry) => entry.id));
    field.select.replaceChildren();
    for (const [label, entries] of [
      ['Saved custom blocks', customBlocks],
      ['Minecraft blocks', vanillaBlocks]
    ]) {
      if (!entries.length) continue;
      const group = document.createElement('optgroup');
      group.label = label;
      for (const entry of entries) {
        const option = document.createElement('option');
        option.value = entry.id;
        option.textContent = entry.name + ' · ' + entry.id;
        group.append(option);
      }
      field.select.append(group);
    }
    const nextValue = available.has(current) ? current
      : available.has(field.fallback) ? field.fallback
      : options[0]?.id || '';
    field.select.value = nextValue;
    field.select.disabled = options.length === 0;
  }
}

function applyTreeSpeciesPreset() {
  const species = $('#treeSpecies').value;
  const preset = treePresets[species];
  const previous = treePresets[previousTreeSpecies] || treePresets.oak;
  if (!preset) return;
  const trunk = $('#treeTrunkBlock');
  const leaves = $('#treeLeavesBlock');
  const nextTrunk = trunk.value === previous.log ? preset.log : trunk.value;
  const nextLeaves = leaves.value === previous.leaves ? preset.leaves : leaves.value;
  $('#treeStyle').value = preset.style;
  previousTreeSpecies = species;
  refreshTreeBlockOptions({ trunk: nextTrunk, leaves: nextLeaves });
}

function addCell(map, id, x, y, z, name, states = {}) {
  const key = x + ',' + y + ',' + z;
  const canonicalName = String(id).includes(':') ? String(id) : 'minecraft:' + id;
  if (!map.has(key)) map.set(key, { id, name: canonicalName, x, y, z, states });
}
function makeTree(options, workspace) {
  const preset = treePresets[options.species];
  if (!preset) throw new Error('Choose a supported tree species.');
  const trunkBlock = String(options.trunkBlock || preset.log);
  const leavesBlock = String(options.leavesBlock || preset.leaves);
  if (!trunkBlock || !leavesBlock) throw new Error('Choose both a trunk block and a canopy block.');
  const height = options.height;
  const radius = options.radius;
  const centerX = Math.floor((workspace.x - 1) / 2);
  const centerZ = Math.floor((workspace.z - 1) / 2);
  const canopyHeight = options.style === 'umbrella' ? 3 : options.style === 'conical' ? 5 : 4;
  const spread = radius + (options.branches ? 1 : 0);
  if (centerX - spread < 0 || centerX + spread >= workspace.x ||
      centerZ - spread < 0 || centerZ + spread >= workspace.z) {
    throw new Error('This tree is wider than the workspace. Increase X and Z or reduce canopy size.');
  }
  if (height + canopyHeight >= workspace.y) {
    throw new Error('This tree is taller than the workspace. Increase Y or reduce trunk height.');
  }

  const cells = new Map();
  const trunkWidth = options.trunkWidth;
  const offsets = trunkWidth === 2 ? [0, 1] : [0];
  for (let y = 0; y < height; y += 1) {
    for (const ox of offsets) for (const oz of offsets) {
      addCell(cells, trunkBlock, centerX + ox, y, centerZ + oz, trunkBlock, { pillar_axis: 'y' });
    }
  }

  const branchCount = options.branches;
  for (let index = 0; index < branchCount; index += 1) {
    const angle = (Math.PI * 2 * index) / Math.max(1, branchCount) + 0.22;
    const dx = Math.round(Math.cos(angle));
    const dz = Math.round(Math.sin(angle));
    const length = Math.max(1, Math.floor(radius * 0.72));
    const branchY = Math.max(2, height - 2 - (index % 2));
    for (let step = 1; step <= length; step += 1) {
      const x = centerX + Math.round(dx * step);
      const z = centerZ + Math.round(dz * step);
      const axis = Math.abs(dx) >= Math.abs(dz) ? 'x' : 'z';
      addCell(cells, trunkBlock, x, branchY + Math.floor(step / 3), z, trunkBlock, { pillar_axis: axis });
    }
  }

  if (options.species === 'mangrove') {
    for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      for (let step = 1; step <= 2; step += 1) {
        addCell(cells, trunkBlock, centerX + dx * step, 0, centerZ + dz * step, trunkBlock,
          { pillar_axis: dx ? 'x' : 'z' });
      }
    }
  }

  const canopyBase = height - 1;
  for (let layer = 0; layer < canopyHeight; layer += 1) {
    let rx = radius;
    let rz = radius;
    if (options.style === 'conical') {
      rx = rz = Math.max(1, radius * (1 - layer / canopyHeight));
    } else if (options.style === 'umbrella') {
      rx = radius;
      rz = Math.max(2, radius * 0.82);
    } else if (options.style === 'broad') {
      rx = radius * 1.08;
      rz = radius;
    } else {
      const vertical = (layer - (canopyHeight - 1) / 2) / (canopyHeight / 2);
      const scale = Math.sqrt(Math.max(0.18, 1 - vertical * vertical));
      rx = rz = radius * scale;
    }
    for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx += 1) {
      for (let dz = -Math.ceil(rz); dz <= Math.ceil(rz); dz += 1) {
        const distance = (dx * dx) / (rx * rx) + (dz * dz) / (rz * rz);
        if (distance > 1.08) continue;
        if (options.style === 'umbrella' && layer === 0 && distance < 0.1) continue;
        const noise = ((Math.abs(dx * 17 + dz * 31 + layer * 13) * 7) % 100) / 100;
        if (noise > options.density) continue;
        const x = centerX + dx;
        const y = canopyBase + layer;
        const z = centerZ + dz;
        if (!cells.has(x + ',' + y + ',' + z)) {
          addCell(cells, leavesBlock, x, y, z, leavesBlock);
        }
      }
    }
  }

  const tree = [...cells.values()];
  if (tree.length > 1800) throw new Error('This tree is too dense. Reduce its canopy size or height.');
  return { tree, preset, trunkBlock, leavesBlock, centerX, centerZ };
}

treeForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  treeButton.disabled = true;
  setMessage(treeStatus, 'Generating tree blocks…');
  try {
    await waitForBuilder();
    const options = {
      species: $('#treeSpecies').value,
      trunkBlock: $('#treeTrunkBlock').value,
      leavesBlock: $('#treeLeavesBlock').value,
      style: $('#treeStyle').value,
      height: Number($('#treeHeight').value),
      radius: Number($('#treeRadius').value),
      trunkWidth: Number($('#treeTrunkWidth').value),
      branches: Number($('#treeBranches').value),
      density: Number($('#treeDensity').value)
    };
    const customSelections = [options.trunkBlock, options.leavesBlock]
      .filter((id) => id && id.includes(':'));
    if (customSelections.some((id) => !builder.hasCustomBlock(id))) {
      await loadCustomLibrary();
    }
    if (!options.trunkBlock || !options.leavesBlock) {
      throw new Error('Choose a trunk block and a canopy block before generating the tree.');
    }
    for (const id of customSelections) {
      if (!builder.hasCustomBlock(id)) {
        throw new Error('The saved custom block ' + id + ' could not be loaded. Refresh the custom block library and try again.');
      }
    }
    const workspace = builder.getWorkspace();
    const result = makeTree(options, workspace);
    const inserted = builder.addBlocks(result.tree);
    if (!inserted.ok) throw new Error(inserted.error || 'The tree could not be placed.');
    const logCount = result.tree.filter((block) => block.id === result.trunkBlock).length;
    const leafCount = result.tree.length - logCount;
    setMessage(treeStatus,
      result.preset.label + ' tree placed at X ' + result.centerX + ', Z ' + result.centerZ +
      ' · ' + result.tree.length + ' blocks (' + logCount + ' trunk/branch, ' + leafCount +
      ' canopy) using ' + result.trunkBlock + ' and ' + result.leavesBlock + '.'
    );
    closeTreeDialog();
    if (window.matchMedia('(max-width: 900px)').matches) builder.setView('canvas');
  } catch (error) {
    setMessage(treeStatus, error.message || 'Tree generation failed.', true);
  } finally {
    treeButton.disabled = false;
  }
});
$('#treeSpecies').addEventListener('change', applyTreeSpeciesPreset);

function validGeometry(model) {
  const geometry = model?.['minecraft:geometry']?.[0];
  if (!geometry || !Array.isArray(geometry.bones) || !geometry.bones.length) return false;
  if (!geometry.bones.every((bone) => bone.cubes === undefined || Array.isArray(bone.cubes))) return false;
  return geometry.bones.reduce((total, bone) => total + (bone.cubes || []).length, 0) > 0;
}
function validateBlockId(value) {
  return /^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(value) && value.length <= 128;
}
function registerLibraryBlock(block) {
  return Boolean(builder?.registerCustomBlock(block));
}
async function loadCustomLibrary() {
  await waitForBuilder();
  $('#treeDimensions').textContent = 'Workspace ' + Object.values(builder.getWorkspace()).join(' × ');
  importButton.disabled = false;
  const merged = new Map();

  try {
    const localBlocks = await listLocalBlocks();
    for (const record of localBlocks) {
      localBlockCache.set(record.id, record);
      const hydrated = localClientBlock(record);
      if (registerLibraryBlock(hydrated)) merged.set(record.id, record);
    }
  } catch (error) {
    setMessage(libraryStatus, error.message || 'Local offline storage is unavailable.', true);
  }
  renderLibrary([...merged.values()].map(localClientBlock));
  refreshTreeBlockOptions();

  if (!customBlockApiAvailable) {
    setMessage(libraryStatus, merged.size
      ? merged.size + ' block(s) available from this device. Online sync is available in the Hatchable-hosted app.'
      : 'No local custom blocks yet. Open the Hatchable-hosted app once to sync your library.');
    return;
  }
  if (!navigator.onLine) {
    setMessage(libraryStatus, merged.size
      ? 'Offline mode · ' + merged.size + ' locally saved custom block(s) ready.'
      : 'Offline mode · no custom blocks have been saved on this device yet.');
    return;
  }

  setMessage(libraryStatus, 'Checking the online library and syncing local changes…');
  try {
    const response = await fetch(customBlockApiUrl);
    if (response.status === 401 || response.status === 403) {
      throw new Error('Sign in as the project owner to sync. Locally saved blocks remain available on this device.');
    }
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Could not load the custom block library.');

    for (const block of payload.blocks || []) {
      let record = merged.get(block.id);
      if (record?.pendingSync) continue;
      const changed = !record || (block.updatedAt && record.serverUpdatedAt !== block.updatedAt);
      record = {
        ...(record || {}),
        id: block.id,
        name: block.name,
        model: block.model,
        renderMode: block.renderMode || 'cutout',
        remoteUrls: block.textureUrls || {},
        textures: changed ? {} : (record.textures || {}),
        updatedAt: block.updatedAt || new Date().toISOString(),
        serverUpdatedAt: block.updatedAt || null,
        pendingSync: false,
        pendingAction: null
      };
      await saveLocalBlock(record);
      merged.set(block.id, record);
      registerLibraryBlock(localClientBlock(record));
    }

    let synced = 0;
    let waiting = 0;
    for (const record of merged.values()) {
      if (!record.pendingSync) continue;
      try {
        await syncLocalBlock(record);
        registerLibraryBlock(localClientBlock(record));
        synced += 1;
      } catch (error) {
        waiting += 1;
        console.warn('[BVB offline] A local custom block is waiting to sync:', record.id, error);
      }
    }

    renderLibrary([...merged.values()].map(localClientBlock));
    refreshTreeBlockOptions();
    const count = merged.size;
    const syncNote = synced ? ' · ' + synced + ' local change(s) synced' : '';
    const waitingNote = waiting ? ' · ' + waiting + ' waiting for account access or a connection' : '';
    setMessage(libraryStatus, count + ' custom block(s) available' + syncNote + waitingNote + '.');
  } catch (error) {
    renderLibrary([...merged.values()].map(localClientBlock));
    refreshTreeBlockOptions();
    setMessage(libraryStatus, (error.message || 'Online library unavailable.') +
      (merged.size ? ' Local blocks are still available on this device.' : ''), true);
  }
}
function renderLibrary(blocks) {
  libraryList.replaceChildren();
  if (!blocks.length) {
    const empty = document.createElement('div');
    empty.className = 'custom-library-empty';
    empty.textContent = 'No custom blocks yet. Import a Bedrock geometry model and its textures above.';
    libraryList.append(empty);
    return;
  }
  for (const block of blocks) {
    const item = document.createElement('div');
    item.className = 'custom-library-item';
    const thumb = document.createElement('img');
    thumb.className = 'custom-library-thumb';
    thumb.alt = '';
    thumb.src = block.textureUrls?.['*'] || Object.values(block.textureUrls || {})[0] || '';
    const copy = document.createElement('div');
    copy.className = 'custom-library-copy';
    const title = document.createElement('strong');
    title.textContent = block.name;
    const id = document.createElement('small');
    id.textContent = block.id;
    const modelMeta = block.model?._bedrockVoxelBuilder || {};
    const modelDetails = document.createElement('small');
    const modelSourceLabel = modelMeta.source === 'vanilla'
      ? 'Model · ' + String(modelMeta.vanillaModelIdentifier || 'vanilla').replace(/^minecraft:geometry\./, '')
      : modelMeta.source === 'texture'
        ? 'Texture-only · Full cube'
        : 'Custom geometry';
    modelDetails.textContent = [
      modelSourceLabel,
      modelMeta.voxelShapeIdentifier ? 'Shape · ' + modelMeta.voxelShapeIdentifier : ''
    ].filter(Boolean).join('  ·  ');
    copy.append(title, id, modelDetails);
    const use = document.createElement('button');
    use.type = 'button';
    use.textContent = 'Use block';
    use.addEventListener('click', async () => {
      use.disabled = true;
      setMessage(libraryStatus, 'Preparing ' + block.name + ' and saving its textures for offline use…');
      try {
        await ensureBlockCached(block);
        if (!builder.selectBlock(block.id)) {
          throw new Error('This custom block could not be selected in the 3D editor.');
        }
        closeBlockDialog();
        setMessage(libraryStatus, block.name + ' is selected. Its model and textures are saved on this device for offline use.');
        if (window.matchMedia('(max-width: 900px)').matches) builder.setView('canvas');
      } catch (error) {
        setMessage(libraryStatus, error.message || 'This custom block could not be prepared.', true);
      } finally {
        use.disabled = false;
      }
    });
    const replace = document.createElement('button');
    replace.type = 'button';
    replace.textContent = 'Replace texture';
    replace.title = 'Replace the texture only. The saved geometry model and block identifier stay unchanged.';
    replace.addEventListener('click', () => {
      blockAwaitingTextureReplacement = block;
      replaceTextureInput.value = '';
      replaceTextureInput.click();
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'custom-delete';
    remove.textContent = 'Delete';
    const placed = builder.getPlacedCount(block.id);
    remove.disabled = placed > 0;
    remove.title = placed
      ? 'Remove the ' + placed + ' placed instance(s) from the workspace before deleting this saved block.'
      : 'Delete this block from the saved library and catalogue';
    remove.addEventListener('click', async () => {
      const currentPlaced = builder.getPlacedCount(block.id);
      if (currentPlaced > 0) {
        remove.disabled = true;
        remove.title = 'Remove the placed instances from the workspace first.';
        setMessage(libraryStatus,
          block.name + ' is still used by ' + currentPlaced + ' placed block(s). Remove those instances before deleting it.',
          true
        );
        return;
      }
      if (!confirm('Delete ' + block.name + ' (' + block.id + ') from the saved custom block library and block catalogue?')) return;
      remove.disabled = true;
      use.disabled = true;
      try {
        // Remove it locally first so it cannot be selected or placed while the
        // storage deletion is in flight. Restore it if the server rejects it.
        if (!builder.removeCustomBlock(block.id)) {
          throw new Error('This block is now in use. Remove its placed instances first.');
        }
        refreshTreeBlockOptions();
        const response = await fetch(customBlockApiUrl + '?id=' + encodeURIComponent(block.id), { method: 'DELETE' });
        if (!response.ok) throw new Error('Could not delete this custom block from the saved library.');
        await deleteLocalBlock(block.id);
        await loadCustomLibrary();
        setMessage(libraryStatus, block.name + ' was deleted from the saved custom block library.');
      } catch (error) {
        if (!builder.hasCustomBlock(block.id)) registerLibraryBlock(block);
        refreshTreeBlockOptions();
        setMessage(libraryStatus, error.message || 'The custom block could not be deleted.', true);
        remove.disabled = builder.getPlacedCount(block.id) > 0;
        use.disabled = false;
      }
    });
    item.append(thumb, copy, use, replace, remove);
    libraryList.append(item);
  }
}
$('#refreshCustomLibrary').addEventListener('click', loadCustomLibrary);

function selectedTextureLayout() {
  return blockForm.querySelector('input[name="customTextureLayout"]:checked')?.value || 'all';
}

function updateTextureLayout() {
  const layout = selectedTextureLayout();
  $('#allFaceTextureFields').hidden = layout !== 'all';
  $('#logTextureFields').hidden = layout !== 'log';
  $('#customBlockTexture').required = layout === 'all';
  $('#customBlockSideTexture').required = layout === 'log';
  $('#customBlockTopTexture').required = layout === 'log';
  $('#customBlockBottomTexture').required = false;
  updateImportModeUI();
  scheduleQuickTextureImport();
}

function selectedModelSource() {
  return blockForm.querySelector('input[name="customModelSource"]:checked')?.value || 'texture';
}

function updateImportModeUI() {
  const source = selectedModelSource();
  const quickAllFaces = source === 'texture' && selectedTextureLayout() === 'all';
  importButton.hidden = quickAllFaces;
  importButton.textContent = source === 'texture'
    ? 'Create textured block'
    : source === 'vanilla'
      ? 'Create block with vanilla model'
      : 'Import custom block';
  if (quickAllFaces && !importInProgress) {
    setMessage(importStatus, 'Quick texture mode · enter the block ID and name, then choose one image. The full-cube block will be created automatically.');
  } else if (source === 'texture' && !importInProgress) {
    setMessage(importStatus, 'Texture-only blocks use one image on all six faces. Select “All faces” for automatic creation, or use Log-style and press Create textured block.');
  }
}

function scheduleQuickTextureImport() {
  clearTimeout(quickImportTimer);
  if (importInProgress || selectedModelSource() !== 'texture' || selectedTextureLayout() !== 'all') return;
  const blockId = $('#customBlockId').value.trim().toLowerCase();
  const blockName = $('#customBlockName').value.trim();
  const texture = $('#customBlockTexture').files?.[0];
  if (!validateBlockId(blockId) || !blockName || !texture || !blockForm.checkValidity()) return;
  quickImportTimer = setTimeout(() => {
    if (importInProgress || selectedModelSource() !== 'texture' || selectedTextureLayout() !== 'all') return;
    if (!blockForm.checkValidity()) return;
    blockForm.requestSubmit();
  }, 450);
}

function updateModelSource() {
  const source = selectedModelSource();
  const custom = source === 'custom';
  const vanilla = source === 'vanilla';
  $('#customModelUploadField').hidden = !custom;
  $('#customVanillaModelFields').hidden = !vanilla;
  $('#customBlockModel').disabled = !custom;
  $('#customBlockModel').required = custom;
  $('#customVanillaModel').disabled = !vanilla;
  $('#customVoxelShape').disabled = !vanilla || !vanillaVoxelShapeRows.length;
  updateVanillaModelHelp();
  updateImportModeUI();
  scheduleQuickTextureImport();
}

function updateVanillaModelHelp() {
  const identifier = $('#customVanillaModel').value;
  $('#customVanillaModelHelp').textContent = vanillaModelDescriptions[identifier] ||
    'Uses the selected vanilla Bedrock geometry with the texture layout chosen below.';
}

function updateVoxelShapePreview() {
  const identifier = $('#customVoxelShape').value;
  const shape = vanillaVoxelShapeRows.find((item) => item.identifier === identifier);
  const preview = $('#customVoxelShapePreview');
  preview.hidden = !shape;
  if (!shape) return;
  $('#customVoxelShapeImage').src = shape.image;
  $('#customVoxelShapeImage').alt = identifier + ' voxel shape';
  $('#customVoxelShapeNotes').textContent = shape.notes || 'No additional notes in the reference.';
}

async function loadVoxelShapeOptions() {
  try {
    const response = await fetch('./voxel-shapes.json');
    if (!response.ok) throw new Error('Voxel shape reference could not be loaded.');
    const data = await response.json();
    vanillaVoxelShapeRows = Array.isArray(data.rows) ? data.rows : [];
    const select = $('#customVoxelShape');
    for (const shape of vanillaVoxelShapeRows) {
      const option = document.createElement('option');
      option.value = shape.identifier;
      option.textContent = shape.identifier;
      select.append(option);
    }
    updateVoxelShapePreview();
  } catch {
    $('#customVoxelShape').disabled = true;
    $('#customVoxelShapeNotes').textContent = 'The optional voxel-shape reference list is unavailable.';
  }
}

function generatedVanillaModel(identifier, cubes) {
  return {
    format_version: '1.12.0',
    'minecraft:geometry': [{
      description: {
        identifier,
        texture_width: 16,
        texture_height: 16,
        visible_bounds_width: 2,
        visible_bounds_height: 2,
        visible_bounds_offset: [0, 0, 0]
      },
      bones: [{
        name: 'root',
        pivot: [0, 0, 0],
        cubes
      }]
    }]
  };
}

function vanillaCube(origin, size) {
  const faceUv = Object.fromEntries(['north', 'east', 'south', 'west', 'up', 'down'].map((face) => [
    face,
    { uv: [0, 0], uv_size: [16, 16] }
  ]));
  return { origin, size, pivot: [0, 0, 0], uv: faceUv };
}

async function createVanillaModel(identifier) {
  if (identifier === 'minecraft:geometry.full_block' || identifier === 'minecraft:geometry.full_block_v1') {
    return generatedVanillaModel(identifier, [
      vanillaCube([-8, 0, -8], [16, 16, 16])
    ]);
  }
  if (identifier === 'minecraft:geometry.cross') {
    return generatedVanillaModel(identifier, [
      vanillaCube([-8, 0, -0.125], [16, 16, 0.25]),
      vanillaCube([-0.125, 0, -8], [0.25, 16, 16])
    ]);
  }
  const path = vanillaModelAssets[identifier];
  if (!path) throw new Error('Choose a supported vanilla block model.');
  const response = await fetch(path);
  if (!response.ok) throw new Error('The selected vanilla model geometry could not be loaded.');
  const model = await response.json();
  if (!validGeometry(model)) throw new Error('The selected vanilla model geometry is invalid.');
  return model;
}

blockForm.querySelectorAll('input[name="customModelSource"]').forEach((input) => {
  input.addEventListener('change', updateModelSource);
});
$('#customVanillaModel').addEventListener('change', updateVanillaModelHelp);
$('#customVoxelShape').addEventListener('change', updateVoxelShapePreview);
$('#customBlockId').addEventListener('input', scheduleQuickTextureImport);
$('#customBlockName').addEventListener('input', scheduleQuickTextureImport);
$('#customBlockTexture').addEventListener('change', scheduleQuickTextureImport);
updateModelSource();
loadVoxelShapeOptions();

blockForm.querySelectorAll('input[name="customTextureLayout"]').forEach((input) => {
  input.addEventListener('change', updateTextureLayout);
});
updateTextureLayout();

function validateTextureFile(file, label, required = true) {
  if (!file) {
    if (required) throw new Error('Choose a ' + label + ' image.');
    return null;
  }
  if (file.size > 5 * 1024 * 1024) throw new Error(label + ' must be 5 MB or smaller.');
  const extension = file.name.match(/\.(png|jpe?g|webp)$/i)?.[0]?.toLowerCase();
  if (!extension) throw new Error(label + ' must be a PNG, JPG, or WebP image.');
  return extension;
}

blockForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearTimeout(quickImportTimer);
  if (importInProgress) return;
  importInProgress = true;
  importButton.disabled = true;
  importButton.textContent = 'Creating…';
  setMessage(importStatus, 'Creating the block and saving its files on this device…');
  let blockId = '';
  try {
    await waitForBuilder();
    blockId = $('#customBlockId').value.trim().toLowerCase();
    const blockName = $('#customBlockName').value.trim();
    const modelSource = selectedModelSource();
    const modelFile = $('#customBlockModel').files[0];
    const vanillaModelIdentifier = $('#customVanillaModel').value;
    const modelIdentifier = modelSource === 'texture' ? 'minecraft:geometry.full_block' : vanillaModelIdentifier;
    const voxelShapeIdentifier = modelSource === 'vanilla' ? ($('#customVoxelShape').value || null) : null;
    const layout = selectedTextureLayout();
    if (!validateBlockId(blockId)) throw new Error('Use a namespaced ID such as custom:ancient_oak.');
    if (!blockName || blockName.length > 80) throw new Error('Enter a display name up to 80 characters.');
    if (modelSource === 'custom' && (!modelFile || modelFile.size > 2 * 1024 * 1024)) {
      throw new Error('Choose one .geo.json model file (maximum 2 MB).');
    }

    const textureFiles = [];
    if (layout === 'all') {
      const file = $('#customBlockTexture').files[0];
      const extension = validateTextureFile(file, 'block texture');
      textureFiles.push({ file, filename: 'all' + extension });
    } else {
      const side = $('#customBlockSideTexture').files[0];
      const top = $('#customBlockTopTexture').files[0];
      const bottom = $('#customBlockBottomTexture').files[0];
      const sideExtension = validateTextureFile(side, 'side texture');
      const topExtension = validateTextureFile(top, 'top texture');
      const bottomExtension = validateTextureFile(bottom, 'bottom texture', false);
      textureFiles.push({ file: side, filename: 'side' + sideExtension });
      textureFiles.push({ file: top, filename: 'up' + topExtension });
      if (bottom) textureFiles.push({ file: bottom, filename: 'down' + bottomExtension });
    }
    const totalTextureBytes = textureFiles.reduce((total, entry) => total + entry.file.size, 0);
    if (totalTextureBytes > 12 * 1024 * 1024) throw new Error('All texture images together must be 12 MB or smaller.');

    let model;
    if (modelSource === 'custom') {
      try { model = JSON.parse(await modelFile.text()); }
      catch { throw new Error('The model file is not valid JSON.'); }
      if (!validGeometry(model)) throw new Error('Model must contain minecraft:geometry with at least one valid cube.');
    } else {
      model = await createVanillaModel(modelIdentifier);
    }
    if (!validGeometry(model)) throw new Error('The selected model must contain minecraft:geometry with at least one valid cube.');
    if (model['minecraft:geometry'][0].bones.length > 128) throw new Error('The model has too many bones (128 maximum).');
    model._bedrockVoxelBuilder = {
      source: modelSource,
      vanillaModelIdentifier: modelSource === 'custom' ? null : modelIdentifier,
      voxelShapeIdentifier
    };

    const textures = {};
    for (const entry of textureFiles) {
      const face = entry.filename.slice(0, entry.filename.lastIndexOf('.')).toLowerCase();
      textures[face === 'all' ? '*' : face] = entry.file;
    }
    const record = {
      id: blockId,
      name: blockName,
      model,
      renderMode: 'cutout',
      remoteUrls: {},
      textures,
      updatedAt: new Date().toISOString(),
      serverUpdatedAt: null,
      pendingSync: true,
      pendingAction: 'upsert'
    };
    await saveLocalBlock(record);
    const localBlock = localClientBlock(record);
    if (!registerLibraryBlock(localBlock)) {
      throw new Error('The block files were saved, but the 3D editor could not register the model.');
    }
    if (!builder.selectBlock(blockId)) throw new Error('The block was saved locally but could not be selected.');

    blockForm.reset();
    updateModelSource();
    updateTextureLayout();
    const modelLabel = modelSource === 'texture'
      ? 'a texture-only full cube'
      : modelSource === 'vanilla'
        ? 'vanilla model ' + vanillaModelIdentifier
        : 'imported custom geometry';
    importStatus.dataset.blockId = blockId;
    setMessage(importStatus, 'Created ' + blockId + ' using ' + modelLabel + '. It is ready in the editor and saved on this device for offline use.');

    // The new block is already registered locally. Refresh the visible list from
    // the in-memory cache instead of fetching and re-saving the entire online library.
    const localBlocks = [...localBlockCache.values()].map(localClientBlock);
    renderLibrary(localBlocks);
    refreshTreeBlockOptions();
    setMessage(libraryStatus, localBlocks.length + ' custom block(s) available on this device.');

    // Online sync must not hold up creation or block the editor. A failed sync
    // leaves the IndexedDB copy queued for the next online library refresh.
    if (customBlockApiAvailable && navigator.onLine) {
      syncLocalBlock(record).then(() => {
        registerLibraryBlock(localClientBlock(record));
        if (importStatus.dataset.blockId === blockId) {
          setMessage(importStatus, 'Created ' + blockId + '. It is saved locally and synced to your online custom-block library.');
        }
        setMessage(libraryStatus, localBlocks.length + ' custom block(s) available · online sync complete.');
      }).catch((error) => {
        if (importStatus.dataset.blockId === blockId) {
          setMessage(importStatus, 'Created ' + blockId + ' and saved it locally. Online sync is queued: ' + (error.message || 'account access or connection is unavailable.'));
        }
      });
    } else if (customBlockApiAvailable) {
      setMessage(importStatus, 'Created ' + blockId + '. It is saved locally and will sync when you are online.');
    }
  } catch (error) {
    setMessage(importStatus, error.message || 'The custom block import failed.', true);
    // Keep a manual retry option visible if automatic texture-only creation fails.
    if (selectedModelSource() === 'texture' && selectedTextureLayout() === 'all') {
      importButton.hidden = false;
      importButton.textContent = 'Retry create textured block';
    }
  } finally {
    importInProgress = false;
    importButton.disabled = false;
    if (!importButton.hidden) {
      const source = selectedModelSource();
      importButton.textContent = source === 'texture'
        ? 'Create textured block'
        : source === 'vanilla'
          ? 'Create block with vanilla model'
          : 'Import custom block';
    }
  }
});

replaceTextureInput.addEventListener('change', async () => {
  const block = blockAwaitingTextureReplacement;
  const file = replaceTextureInput.files?.[0];
  blockAwaitingTextureReplacement = null;
  if (!block || !file) return;
  try {
    validateTextureFile(file, 'replacement texture');
    const existing = await getLocalBlock(block.id);
    const record = {
      ...(existing || {}),
      id: block.id,
      name: block.name,
      model: block.model,
      renderMode: block.renderMode || existing?.renderMode || 'cutout',
      remoteUrls: {},
      textures: { '*': file },
      updatedAt: new Date().toISOString(),
      serverUpdatedAt: existing?.serverUpdatedAt || block.updatedAt || null,
      pendingSync: true,
      pendingAction: existing?.serverUpdatedAt || block.updatedAt ? 'replace-texture' : 'upsert'
    };
    await saveLocalBlock(record);
    registerLibraryBlock(localClientBlock(record));

    let syncMessage = 'The new texture is saved locally and will sync when online.';
    if (customBlockApiAvailable && navigator.onLine) {
      try {
        await syncLocalBlock(record);
        registerLibraryBlock(localClientBlock(record));
        syncMessage = 'The texture was synced to the online library.';
      } catch (error) {
        syncMessage = 'The texture is saved locally. Online sync is pending: ' + (error.message || 'connection or account access is unavailable.');
      }
    }
    setMessage(importStatus, 'Replaced the texture for ' + block.id + '. The saved model and identifier were not changed. ' + syncMessage);
    await loadCustomLibrary();
  } catch (error) {
    setMessage(importStatus, error.message || 'The texture could not be replaced.', true);
  } finally {
    replaceTextureInput.value = '';
  }
});

waitForBuilder().then(() => {
  loadCustomLibrary();
  $('#treeDimensions').textContent = 'Workspace ' + Object.values(builder.getWorkspace()).join(' × ');
}).catch(() => {});