const vaultButton = document.querySelector('#vaultButton');
const welcomeVaultButton = document.querySelector('#welcomeVaultButton');
const tree = document.querySelector('#projectTree');
const content = document.querySelector('#content');
const createDialog = document.querySelector('#createDialog');
const createForm = document.querySelector('#createForm');
const nameInput = document.querySelector('#nameInput');
const saveState = document.querySelector('#saveState');
const toast = document.querySelector('#toast');
const themeToggleButton = document.querySelector('#themeToggleButton');

let vaultHandle = null;
let savedVaultHandle = null;
let projects = [];
let currentProject = null;
let currentFolder = null;
let currentFolderParent = null;
let currentFolderPath = [];
let activeNote = null;
let activeNotePath = [];
let createMode = 'project';
let expandedPaths = new Set();
let saveTimer = null;
let toastTimer = null;
let previewObjectUrls = [];
let draggedTreeEntry = null;

const IMAGE_DIRECTORY_NAME = '__data';
const LEGACY_IMAGE_DIRECTORY_NAMES = ['__images', '__images__'];
const ARCHIVE_DIRECTORY_NAME = '__bin';
const HIDDEN_DIRECTORY_NAMES = new Set([IMAGE_DIRECTORY_NAME, ...LEGACY_IMAGE_DIRECTORY_NAMES, 'images', ARCHIVE_DIRECTORY_NAME]);
const LAST_PROJECT_STORAGE_KEY = 'notizraum.last-project';
const VAULT_HANDLE_DATABASE = 'notizraum-browser-settings';
const VAULT_HANDLE_STORE = 'handles';
const SAVED_VAULT_HANDLE_KEY = 'last-vault';
const FOLDER_METADATA_FILENAME = '.data.json';
const PROJECT_ORDER_FILENAME = '.projects.json';
const THEME_STORAGE_KEY = 'notizraum.theme';
const languageCatalog = window.NOTIZRAUM_LANGUAGE;
const locale = languageCatalog.locale;
const messages = languageCatalog.messages;
const folderMetadataWrites = new WeakMap();

function translate(key, values = {}) {
  const template = messages[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_match, name) => String(values[name] ?? `{${name}}`));
}

function applyStaticTranslations() {
  document.documentElement.lang = locale;
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    element.textContent = translate(element.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((element) => {
    element.placeholder = translate(element.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((element) => {
    element.title = translate(element.dataset.i18nTitle);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((element) => {
    element.setAttribute('aria-label', translate(element.dataset.i18nAriaLabel));
  });
}

function applyDefaultTranslations() {
  applyStaticTranslations();
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
}

function applyTheme(theme, savePreference = false) {
  const isDark = theme === 'dark';
  const action = translate(isDark ? 'themeEnableLight' : 'themeEnableDark');
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  themeToggleButton.setAttribute('aria-label', action);
  themeToggleButton.setAttribute('title', action);
  themeToggleButton.setAttribute('aria-pressed', String(isDark));
  themeToggleButton.querySelector('span').textContent = isDark ? '☀' : '☾';
  document.querySelector('meta[name="theme-color"]').content = isDark ? '#171d19' : '#f7f7f4';
  if (savePreference) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch {
      // The theme still changes for the current session if storage is unavailable
    }
  }
}

try {
  applyTheme(localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light');
} catch {
  applyTheme('light');
}

const supportsFileAccess = 'showDirectoryPicker' in window;
if (!supportsFileAccess) document.querySelector('#compatibilityNote').hidden = false;

vaultButton.addEventListener('click', chooseVault);
welcomeVaultButton.addEventListener('click', chooseVault);
themeToggleButton.addEventListener('click', () => {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark', true);
});
document.querySelector('#newProjectButton').addEventListener('click', () => openCreateDialog('project'));
document.querySelector('#newFolderButton').addEventListener('click', () => openCreateDialog('folder'));
document.querySelector('#newNoteButton').addEventListener('click', () => openCreateDialog('note'));
document.querySelector('#renameItemButton').addEventListener('click', renameSelectedItem);
document.querySelector('#deleteItemButton').addEventListener('click', deleteSelectedItem);
document.querySelector('#emptyTrashButton').addEventListener('click', emptyTrash);
document.querySelector('#closeDialog').addEventListener('click', () => createDialog.close());
document.querySelector('#cancelDialog').addEventListener('click', () => createDialog.close());
const trashDialog = document.querySelector('#trashDialog');
document.querySelector('#closeTrashDialog').addEventListener('click', () => trashDialog.close('cancel'));
const deleteEntryDialog = document.querySelector('#deleteEntryDialog');
document.querySelector('#closeDeleteEntryDialog').addEventListener('click', () => deleteEntryDialog.close('cancel'));
createForm.addEventListener('submit', handleCreate);
void initializeApp();

async function initializeApp() {
  applyDefaultTranslations();
  renderLastProjectHint();
  await restoreSavedVault();
}

async function chooseVault() {
  if (!supportsFileAccess) {
    showToast(translate('vaultOpenUnsupported'));
    return;
  }
  try {
    const picked = await window.showDirectoryPicker({ mode: 'readwrite' });
    await connectVault(picked, true);
  } catch (error) {
    if (error.name !== 'AbortError') showToast(translate('vaultOpenError', { details: error.message }));
  }
}

async function restoreSavedVault() {
  if (!supportsFileAccess) return;
  try {
    const handle = await getSavedVaultHandle();
    if (!handle) return;
    savedVaultHandle = handle;
    const permission = await handle.queryPermission({ mode: 'readwrite' });
    if (permission === 'granted') await connectVault(handle, false);
    else {
      const hint = document.querySelector('#lastProjectHint');
      if (hint) {
        const lastProject = loadLastProject();
        hint.textContent = lastProject
          ? translate('lastProjectPermissionHint', { projectName: lastProject.projectName })
          : translate('vaultPermissionRequired');
        hint.hidden = false;
      }
    }
  } catch (error) {
    showToast(translate('vaultRestoreError', { details: error.message }));
  }
}

async function connectVault(handle, requestPermission) {
  let permission = await handle.queryPermission({ mode: 'readwrite' });
  if (permission !== 'granted' && requestPermission) permission = await handle.requestPermission({ mode: 'readwrite' });
  if (permission !== 'granted') {
    showToast(translate('vaultPermissionRequired'));
    return false;
  }

  vaultHandle = handle;
  savedVaultHandle = handle;
  try {
    await handle.getDirectoryHandle(ARCHIVE_DIRECTORY_NAME, { create: true });
  } catch (error) {
    showToast(translate('archiveCreateError', { archiveName: ARCHIVE_DIRECTORY_NAME, details: error.message }));
  }
  currentProject = null;
  currentFolder = null;
  currentFolderParent = null;
  currentFolderPath = [];
  activeNote = null;
  activeNotePath = [];
  const lastProjectHint = document.querySelector('#lastProjectHint');
  if (lastProjectHint) lastProjectHint.hidden = true;
  document.querySelector('#vaultName').textContent = handle.name;
  document.querySelector('#vaultHint').textContent = translate('vaultConnectedHint');
  document.querySelector('#newProjectButton').disabled = false;
  await updateTrashButton();
  try {
    await saveVaultHandle(handle);
  } catch (error) {
    showToast(translate('vaultRememberError', { details: error.message }));
  }
  await refreshProjects();
  const lastProject = loadLastProject();
  const restoredProject = lastProject?.vaultName === handle.name
    ? projects.find((project) => project.name === lastProject.projectName)
    : null;
  if (restoredProject) {
    currentProject = restoredProject;
    currentFolder = restoredProject.handle;
    currentFolderParent = handle;
    currentFolderPath = [restoredProject.name];
    expandedPaths.add(pathKey(currentFolderPath));
    await renderTree();
    renderProject(restoredProject);
  } else if (projects.length === 0) renderEmptyWorkspace();
  updateControls();
  setSaveState('saved', 'saveReady');
  return true;
}

function openHandleDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(VAULT_HANDLE_DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(VAULT_HANDLE_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveVaultHandle(handle) {
  const database = await openHandleDatabase();
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(VAULT_HANDLE_STORE, 'readwrite');
      transaction.objectStore(VAULT_HANDLE_STORE).put(handle, SAVED_VAULT_HANDLE_KEY);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

async function getSavedVaultHandle() {
  const database = await openHandleDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(VAULT_HANDLE_STORE, 'readonly');
      const request = transaction.objectStore(VAULT_HANDLE_STORE).get(SAVED_VAULT_HANDLE_KEY);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

function loadLastProject() {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_PROJECT_STORAGE_KEY) || 'null');
    return saved && typeof saved.vaultName === 'string' && typeof saved.projectName === 'string' ? saved : null;
  } catch {
    return null;
  }
}

function renderLastProjectHint() {
  const hint = document.querySelector('#lastProjectHint');
  const saved = loadLastProject();
  if (!hint || !saved) return;
  hint.textContent = translate('lastProjectHint', { projectName: saved.projectName });
  hint.hidden = false;
}

function rememberLastProject(project) {
  if (!vaultHandle || !project) return;
  try {
    localStorage.setItem(LAST_PROJECT_STORAGE_KEY, JSON.stringify({ vaultName: vaultHandle.name, projectName: project.name }));
    const hint = document.querySelector('#lastProjectHint');
    if (hint) hint.hidden = true;
  } catch {
    showToast(translate('rememberProjectError'));
  }
}

function forgetLastProject(project) {
  const saved = loadLastProject();
  if (saved?.vaultName !== vaultHandle?.name || saved?.projectName !== project.name) return;
  try {
    localStorage.removeItem(LAST_PROJECT_STORAGE_KEY);
    const hint = document.querySelector('#lastProjectHint');
    if (hint) hint.hidden = true;
  } catch {
    // The deleted project will not be found on the next start, even if this preference remains
  }
}

async function refreshProjects() {
  projects = [];
  for await (const [name, handle] of vaultHandle.entries()) {
    if (handle.kind === 'directory' && !name.startsWith('.') && !HIDDEN_DIRECTORY_NAMES.has(name.toLocaleLowerCase('en-US'))) projects.push({ name, handle });
  }
  const storedOrder = await readProjectOrder();
  const orderIndex = new Map(storedOrder.map((name, index) => [name, index]));
  projects.sort((a, b) => {
    const aIndex = orderIndex.get(a.name);
    const bIndex = orderIndex.get(b.name);
    if (aIndex !== undefined || bIndex !== undefined) return (aIndex ?? Number.MAX_SAFE_INTEGER) - (bIndex ?? Number.MAX_SAFE_INTEGER);
    return a.name.localeCompare(b.name, 'de', { sensitivity: 'base' });
  });
  await renderTree();
}

async function readProjectOrder() {
  try {
    const handle = await vaultHandle.getFileHandle(PROJECT_ORDER_FILENAME);
    const data = JSON.parse(await (await handle.getFile()).text());
    return Array.isArray(data.order) ? data.order.filter((name) => typeof name === 'string') : [];
  } catch (error) {
    if (error.name !== 'NotFoundError') console.warn(translate('projectOrderReadError'), error);
    return [];
  }
}

async function saveProjectOrder(order) {
  const handle = await vaultHandle.getFileHandle(PROJECT_ORDER_FILENAME, { create: true });
  await writeFile(handle, `${JSON.stringify({ version: 1, order }, null, 2)}\n`);
}

async function renderTree() {
  const scrollTop = tree.scrollTop;
  const focusedPath = tree.contains(document.activeElement)
    ? document.activeElement.dataset.treePath
    : null;
  tree.replaceChildren();
  try {
    if (!vaultHandle) {
      tree.innerHTML = `<div class="tree-empty">${escapeHtml(translate('treeConnectPrompt'))}</div>`;
      return;
    }
    if (projects.length === 0) {
      tree.innerHTML = `<div class="tree-empty">${escapeHtml(translate('treeNoProjects'))}</div>`;
      return;
    }
    for (const project of projects) {
      const path = [project.name];
      const expanded = expandedPaths.has(pathKey(path));
      const childCount = await countVisibleEntries(project.handle);
      const row = makeTreeRow(project.name, 'project', path, expanded, currentProject?.name === project.name && !activeNote && pathKey(currentFolderPath) === pathKey(path), childCount);
      tree.append(row);
      row.addEventListener('click', async () => {
        row.focus({ preventScroll: true });
        currentProject = project;
        currentFolder = project.handle;
        currentFolderParent = vaultHandle;
        currentFolderPath = path;
        activeNote = null;
        activeNotePath = [];
        rememberLastProject(project);
        toggleExpanded(path);
        await renderTree();
        renderProject(project);
        updateControls();
      });
      attachDragSource(row, 'project', path);
      attachProjectDropTarget(row, project);
      if (expanded) {
        const children = document.createElement('div');
        children.className = 'tree-children';
        await appendDirectoryEntries(children, project.handle, path);
        tree.append(children);
      }
    }
  } finally {
    tree.scrollTop = scrollTop;
    if (focusedPath) {
      const focusedRow = [...tree.querySelectorAll('.tree-item')]
        .find((row) => row.dataset.treePath === focusedPath);
      focusedRow?.focus({ preventScroll: true });
    }
  }
}

async function countVisibleEntries(directoryHandle) {
  let count = 0;
  try {
    for await (const [name, handle] of directoryHandle.entries()) {
      if (handle.kind === 'directory') {
        if (!HIDDEN_DIRECTORY_NAMES.has(name.toLocaleLowerCase('en-US'))) count++;
      } else if (name.toLowerCase().endsWith('.md')) count++;
    }
    return count;
  } catch (error) {
    console.warn(translate('treeReadError'), error);
    return null;
  }
}

async function appendDirectoryEntries(parent, directoryHandle, parentPath) {
  const entries = [];
  for await (const [name, handle] of directoryHandle.entries()) {
    if (handle.kind === 'directory' && !HIDDEN_DIRECTORY_NAMES.has(name.toLocaleLowerCase('en-US'))) entries.push({ name, handle, kind: 'folder' });
    else if (name.toLowerCase().endsWith('.md')) entries.push({ name, handle, kind: 'note' });
  }
  const orderIndex = new Map((await readFolderMetadata(directoryHandle)).noteOrder.map((name, index) => [name, index]));
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    if (a.kind === 'note') {
      const aIndex = orderIndex.get(a.name);
      const bIndex = orderIndex.get(b.name);
      if (aIndex !== undefined || bIndex !== undefined) return (aIndex ?? Number.MAX_SAFE_INTEGER) - (bIndex ?? Number.MAX_SAFE_INTEGER);
    }
    return a.name.localeCompare(b.name, 'de', { sensitivity: 'base' });
  });
  for (const entry of entries) {
    const path = [...parentPath, entry.name];
    const expanded = entry.kind === 'folder' && expandedPaths.has(pathKey(path));
    const isActiveNote = entry.kind === 'note' && activeNotePath.length > 0 && pathKey(activeNotePath) === pathKey(path);
    const isActiveFolder = entry.kind === 'folder' && !activeNote && pathKey(currentFolderPath) === pathKey(path);
    const childCount = entry.kind === 'folder' ? await countVisibleEntries(entry.handle) : null;
    const row = makeTreeRow(entry.kind === 'note' ? entry.name.replace(/\.md$/i, '') : entry.name, entry.kind, path, expanded, isActiveNote || isActiveFolder, childCount);
    parent.append(row);
    row.addEventListener('click', async (event) => {
      event.stopPropagation();
      row.focus({ preventScroll: true });
      currentProject = projects.find((project) => project.name === parentPath[0]) ?? null;
      rememberLastProject(currentProject);
      if (entry.kind === 'folder') {
        currentFolder = entry.handle;
        currentFolderParent = directoryHandle;
        currentFolderPath = path;
        activeNote = null;
        activeNotePath = [];
        toggleExpanded(path);
        await renderTree();
        renderFolder(entry.name, path);
      } else {
        currentFolder = directoryHandle;
        currentFolderPath = parentPath;
        await openNote(entry.handle, path, directoryHandle);
        await renderTree();
      }
      updateControls();
    });
    if (entry.kind === 'folder') {
      attachDragSource(row, 'folder', path);
      attachDropTarget(row, 'folder', path);
    }
    else {
      attachDragSource(row, 'note', path);
      attachNoteDropTarget(row, path);
    }
    if (expanded) {
      const nested = document.createElement('div');
      nested.className = 'tree-children';
      parent.append(nested);
      await appendDirectoryEntries(nested, entry.handle, path);
    }
  }
}

function makeTreeRow(label, kind, path, expanded, active, childCount = null) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = `tree-item${kind === 'project' ? ' project-row' : ''}${kind === 'note' ? ' note-row' : ''}${active ? ' active' : ''}`;
  row.setAttribute('role', 'treeitem');
  row.setAttribute('aria-expanded', String(expanded));
  row.dataset.treePath = JSON.stringify(path);
  row.style.paddingLeft = kind === 'project' ? '8px' : '7px';
  const arrow = document.createElement('span');
  arrow.className = 'tree-arrow';
  arrow.textContent = kind === 'note' ? '' : (expanded ? '▾' : '▸');
  const icon = document.createElement('span');
  icon.className = 'tree-icon';
  icon.textContent = kind === 'note' ? '◌' : (kind === 'project' ? '▰' : '▱');
  const text = document.createElement('span');
  text.className = 'tree-label';
  text.textContent = label;
  row.append(arrow, icon, text);
  if (childCount > 0) {
    const count = document.createElement('span');
    count.className = 'tree-count';
    count.textContent = `(${childCount})`;
    count.title = translate(childCount === 1 ? 'treeCountTooltipOne' : 'treeCountTooltipMany', { count: childCount });
    row.append(count);
  }
  return row;
}

function attachDragSource(row, kind, path) {
  row.draggable = true;
  row.title = translate('dragSourceTooltip');
  row.addEventListener('dragstart', (event) => {
    draggedTreeEntry = { kind, path };
    event.dataTransfer.setData('application/x-notizraum-entry', JSON.stringify({ kind, path }));
    event.dataTransfer.effectAllowed = 'move';
    row.classList.add('dragging');
  });
  row.addEventListener('dragend', () => {
    draggedTreeEntry = null;
    row.classList.remove('dragging');
    tree.querySelectorAll('.drop-target').forEach((target) => {
      target.classList.remove('drop-target');
      delete target.dataset.dropPosition;
    });
  });
}

function attachDropTarget(row, kind, path) {
  row.title = translate('dropFolderTooltip');
  row.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('application/x-notizraum-entry')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    row.classList.add('drop-target');
  });
  row.addEventListener('dragleave', (event) => {
    if (!row.contains(event.relatedTarget)) row.classList.remove('drop-target');
  });
  row.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    row.classList.remove('drop-target');
    try {
      const payload = JSON.parse(event.dataTransfer.getData('application/x-notizraum-entry'));
      void moveTreeEntry(payload, { kind, path });
    } catch (error) {
      showToast(translate('treeMoveError', { details: error.message }));
    }
  });
}

function attachNoteDropTarget(row, path) {
  row.title = translate('noteOrderDropTooltip');
  row.addEventListener('dragover', (event) => {
    if (draggedTreeEntry?.kind !== 'note'
      || pathKey(draggedTreeEntry.path.slice(0, -1)) !== pathKey(path.slice(0, -1))
      || pathKey(draggedTreeEntry.path) === pathKey(path)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const bounds = row.getBoundingClientRect();
    row.dataset.dropPosition = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
    row.classList.add('drop-target');
  });
  row.addEventListener('dragleave', (event) => {
    if (!row.contains(event.relatedTarget)) {
      row.classList.remove('drop-target');
      delete row.dataset.dropPosition;
    }
  });
  row.addEventListener('drop', (event) => {
    if (draggedTreeEntry?.kind !== 'note'
      || pathKey(draggedTreeEntry.path.slice(0, -1)) !== pathKey(path.slice(0, -1))) return;
    event.preventDefault();
    event.stopPropagation();
    const position = row.dataset.dropPosition ?? 'after';
    row.classList.remove('drop-target');
    delete row.dataset.dropPosition;
    try {
      const payload = JSON.parse(event.dataTransfer.getData('application/x-notizraum-entry'));
      void reorderNote(payload.path, path, position);
    } catch (error) {
      showToast(translate('noteOrderSaveError', { details: error.message }));
    }
  });
}

function attachProjectDropTarget(row, project) {
  row.title = translate('dropProjectTooltip');
  row.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('application/x-notizraum-entry')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const bounds = row.getBoundingClientRect();
    row.dataset.dropPosition = event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after';
    row.classList.add('drop-target');
  });
  row.addEventListener('dragleave', (event) => {
    if (!row.contains(event.relatedTarget)) {
      row.classList.remove('drop-target');
      delete row.dataset.dropPosition;
    }
  });
  row.addEventListener('drop', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const position = row.dataset.dropPosition ?? 'after';
    row.classList.remove('drop-target');
    delete row.dataset.dropPosition;
    try {
      const payload = JSON.parse(event.dataTransfer.getData('application/x-notizraum-entry'));
      if (payload.kind === 'project') void reorderProject(payload.path?.[0], project.name, position);
      else void moveTreeEntry(payload, { kind: 'project', path: [project.name] });
    } catch (error) {
      showToast(translate('treeMoveError', { details: error.message }));
    }
  });
}

async function reorderProject(sourceName, targetName, position) {
  if (!sourceName || !targetName || sourceName === targetName) return;
  const order = projects.map((project) => project.name);
  const sourceIndex = order.indexOf(sourceName);
  const targetIndex = order.indexOf(targetName);
  if (sourceIndex < 0 || targetIndex < 0) return;

  order.splice(sourceIndex, 1);
  const adjustedTargetIndex = order.indexOf(targetName);
  order.splice(adjustedTargetIndex + (position === 'after' ? 1 : 0), 0, sourceName);
  if (order.every((name, index) => name === projects[index].name)) return;

  try {
    await saveProjectOrder(order);
    projects.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    await renderTree();
    showToast(translate('projectOrderSaved'));
  } catch (error) {
    showToast(translate('projectOrderSaveError', { details: error.message }));
  }
}

async function reorderNote(sourcePath, targetPath, position) {
  if (!Array.isArray(sourcePath) || !Array.isArray(targetPath)
    || sourcePath.length < 2 || targetPath.length < 2
    || pathKey(sourcePath.slice(0, -1)) !== pathKey(targetPath.slice(0, -1))
    || pathKey(sourcePath) === pathKey(targetPath)) return;

  const project = projects.find((entry) => entry.name === sourcePath[0]);
  if (!project) return;

  try {
    const directory = await resolveDirectoryPath(project.handle, sourcePath.slice(1, -1));
    const metadata = await readFolderMetadata(directory);
    const noteNames = [];
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind === 'file' && name.toLowerCase().endsWith('.md')) noteNames.push(name);
    }
    const orderIndex = new Map(metadata.noteOrder.map((name, index) => [name, index]));
    noteNames.sort((a, b) => {
      const aIndex = orderIndex.get(a);
      const bIndex = orderIndex.get(b);
      if (aIndex !== undefined || bIndex !== undefined) return (aIndex ?? Number.MAX_SAFE_INTEGER) - (bIndex ?? Number.MAX_SAFE_INTEGER);
      return a.localeCompare(b, 'de', { sensitivity: 'base' });
    });

    const originalOrder = [...noteNames];
    const sourceName = sourcePath.at(-1);
    const targetName = targetPath.at(-1);
    const sourceIndex = noteNames.indexOf(sourceName);
    if (sourceIndex < 0 || !noteNames.includes(targetName)) return;
    noteNames.splice(sourceIndex, 1);
    const targetIndex = noteNames.indexOf(targetName);
    noteNames.splice(targetIndex + (position === 'after' ? 1 : 0), 0, sourceName);
    if (noteNames.every((name, index) => name === originalOrder[index])) return;

    await updateFolderMetadata(directory, (latestMetadata) => {
      latestMetadata.noteOrder = noteNames;
      return latestMetadata;
    });
    await renderTree();
    showToast(translate('noteOrderSaved'));
  } catch (error) {
    showToast(translate('noteOrderSaveError', { details: error.message }));
  }
}

function toggleExpanded(path) {
  const key = pathKey(path);
  expandedPaths.has(key) ? expandedPaths.delete(key) : expandedPaths.add(key);
}

function pathKey(path) { return path.join('\u0000'); }

function openCreateDialog(mode) {
  if (!vaultHandle && mode === 'project') return chooseVault();
  if (mode !== 'project' && !currentProject) {
    showToast(translate('selectProjectFirst'));
    return;
  }
  createMode = mode;
  let settings;
  if (mode === 'project') {
    settings = { title: translate('createProjectTitle'), description: translate('createProjectDescription'), label: translate('projectNameLabel'), submit: translate('createProjectButton'), placeholder: translate('sampleProject'), hint: translate('projectCreateHint') };
  } else if (mode === 'folder') {
    const isSubfolder = currentFolderPath.length > 1;
    const path = currentFolderPath.slice(1).join(' / ') || currentProject.name;
    settings = {
      title: translate(isSubfolder ? 'createSubfolderTitle' : 'createFolderTitle'),
      description: translate('createFolderDescription'),
      label: translate(isSubfolder ? 'createSubfolderNameLabel' : 'createFolderNameLabel'),
      submit: translate(isSubfolder ? 'createSubfolderButton' : 'createFolderButton'),
      placeholder: translate('sampleFolder'), hint: translate('createFolderHint', { path })
    };
  } else {
    settings = { title: translate('createNoteTitle'), description: translate('createNoteDescription'), label: translate('createNoteNameLabel'), submit: translate('createNoteButton'), placeholder: translate('sampleNote'), hint: translate('createNoteHint') };
  }
  document.querySelector('#dialogEyebrow').textContent = translate(mode === 'note' ? 'createMarkdownEyebrow' : 'createEyebrow');
  document.querySelector('#dialogTitle').textContent = settings.title;
  document.querySelector('#dialogDescription').textContent = settings.description;
  document.querySelector('#nameLabel').textContent = settings.label;
  document.querySelector('#createSubmit').textContent = settings.submit;
  document.querySelector('#inputHint').textContent = settings.hint;
  nameInput.placeholder = settings.placeholder;
  nameInput.value = '';
  clearCreateError();
  createDialog.showModal();
  requestAnimationFrame(() => nameInput.focus());
}

function openRenameDialog(kind) {
  const note = activeNote;
  let oldName = '';
  if (kind === 'note') oldName = note?.name ?? '';
  else if (kind === 'project') oldName = currentProject?.name ?? '';
  else oldName = currentFolderPath.at(-1) ?? '';

  createMode = `rename-${kind}`;
  const isNote = kind === 'note';
  document.querySelector('#dialogEyebrow').textContent = translate('renameEyebrow');
  document.querySelector('#dialogTitle').textContent = translate(isNote ? 'renameNoteTitle' : kind === 'project' ? 'renameProjectTitle' : 'renameFolderTitle');
  document.querySelector('#dialogDescription').textContent = translate(isNote ? 'renameDescription' : kind === 'project' ? 'renameProjectDescription' : 'renameFolderDescription');
  document.querySelector('#nameLabel').textContent = translate(isNote ? 'renameNoteLabel' : kind === 'project' ? 'renameProjectLabel' : 'renameFolderLabel');
  document.querySelector('#createSubmit').textContent = translate('renameButtonSubmit');
  document.querySelector('#inputHint').textContent = isNote ? translate('createNoteHint') : translate('nameInputHint');
  nameInput.placeholder = oldName;
  nameInput.value = oldName;
  clearCreateError();
  createDialog.showModal();
  requestAnimationFrame(() => {
    nameInput.focus();
    nameInput.select();
  });
}

function showCreateError(message) {
  const errorMessage = document.querySelector('#createError');
  errorMessage.textContent = message;
  errorMessage.hidden = false;
  nameInput.setAttribute('aria-invalid', 'true');
  nameInput.focus();
}

function clearCreateError() {
  const errorMessage = document.querySelector('#createError');
  errorMessage.textContent = '';
  errorMessage.hidden = true;
  nameInput.removeAttribute('aria-invalid');
}

async function handleCreate(event) {
  event.preventDefault();
  clearCreateError();
  const name = sanitizeName(nameInput.value);
  if (!name) {
    showCreateError(translate('validNameRequired'));
    return;
  }
  if (createMode.startsWith('rename-')) {
    await renameItem(createMode.slice('rename-'.length), name);
    return;
  }
  try {
    if (createMode === 'project') {
      const projectNameExists = projects.some((project) => project.name.toLocaleLowerCase('de') === name.toLocaleLowerCase('de'));
      if (projectNameExists || await entryExists(vaultHandle, name)) {
        showCreateError(translate('duplicateProject', { name }));
        return;
      }
      const handle = await vaultHandle.getDirectoryHandle(name, { create: true });
      await ensureFolderMetadata(handle);
      currentProject = { name, handle };
      currentFolder = handle;
      currentFolderParent = vaultHandle;
      currentFolderPath = [name];
      expandedPaths.add(pathKey([name]));
      activeNote = null;
      rememberLastProject(currentProject);
      await refreshProjects();
      renderProject(currentProject);
    } else if (createMode === 'folder') {
      const parentFolder = currentFolder;
      if (await entryExists(parentFolder, name)) {
        showCreateError(translate('duplicateFolderEntry', { name }));
        return;
      }
      const handle = await parentFolder.getDirectoryHandle(name, { create: true });
      await ensureFolderMetadata(handle);
      const path = [...selectedFolderPath(), name];
      expandedPaths.add(pathKey(path.slice(0, -1)));
      expandedPaths.add(pathKey(path));
      currentFolder = handle;
      currentFolderParent = parentFolder;
      currentFolderPath = path;
      activeNote = null;
      await refreshProjects();
      renderFolder(name, path);
    } else {
      const filename = name.toLowerCase().endsWith('.md') ? name : `${name}.md`;
      if (await entryExists(currentFolder, filename)) {
        showCreateError(translate('duplicateNote', { name: filename }));
        return;
      }
      const fileHandle = await currentFolder.getFileHandle(filename, { create: true });
      const relativePath = [...selectedFolderPath(), filename];
      await writeFile(fileHandle, '');
      const createdAt = new Date().toISOString();
      await setNoteMetadata(currentFolder, filename, createdAt, createdAt);
      expandedPaths.add(pathKey(relativePath.slice(0, -1)));
      await openNote(fileHandle, relativePath, currentFolder, 'edit');
      await refreshProjects();
    }
    createDialog.close();
    updateControls();
    setSaveState('saved', 'saveSaved');
    showToast(translate(createMode === 'note' ? 'noteCreated' : createMode === 'folder' ? 'folderCreated' : 'projectCreated'));
  } catch (error) {
    showCreateError(translate('createFailed', { details: error.message }));
  }
}

function sanitizeName(value) {
  return value.trim().replace(/[\\/:*?"<>|]/g, '-').replace(/[. ]+$/g, '').slice(0, 80);
}

function imageReferencesInMarkdown(markdown) {
  const references = new Map();
  const linkPattern = /!?\[[^\]]*\]\(([^)\s]+)\)/g;
  for (const match of markdown.matchAll(linkPattern)) {
    const source = match[1];
    for (const directoryName of [IMAGE_DIRECTORY_NAME, ...LEGACY_IMAGE_DIRECTORY_NAMES]) {
      const prefix = `${directoryName}/`;
      if (!source.startsWith(prefix)) continue;
      const filename = decodeDataFilename(source.slice(prefix.length));
      if (!filename || filename.includes('/') || filename.includes('\\') || filename === '.' || filename === '..') continue;
      if (!references.has(directoryName)) references.set(directoryName, new Set());
      references.get(directoryName).add(filename);
    }
  }
  return references;
}

async function removeUnreferencedImages(directoryHandle) {
  const referencedImages = new Map();
  for await (const [name, handle] of directoryHandle.entries()) {
    if (handle.kind !== 'file' || !name.toLowerCase().endsWith('.md')) continue;
    const markdown = await (await handle.getFile()).text();
    for (const [directoryName, filenames] of imageReferencesInMarkdown(markdown)) {
      if (!referencedImages.has(directoryName)) referencedImages.set(directoryName, new Set());
      for (const filename of filenames) referencedImages.get(directoryName).add(filename);
    }
  }

  for (const directoryName of [IMAGE_DIRECTORY_NAME, ...LEGACY_IMAGE_DIRECTORY_NAMES]) {
    let imagesDirectory;
    try {
      imagesDirectory = await directoryHandle.getDirectoryHandle(directoryName);
    } catch (error) {
      if (error.name === 'NotFoundError') continue;
      throw error;
    }

    const usedFiles = referencedImages.get(directoryName) ?? new Set();
    for await (const [name, handle] of imagesDirectory.entries()) {
      if (handle.kind === 'file' && !usedFiles.has(name)) await imagesDirectory.removeEntry(name);
    }

    let isEmpty = true;
    for await (const _entry of imagesDirectory.entries()) {
      isEmpty = false;
      break;
    }
    if (isEmpty) await directoryHandle.removeEntry(directoryName);
  }
}

async function collectTrashEntries(directoryHandle, path = []) {
  const entries = [];
  for await (const [name, handle] of directoryHandle.entries()) {
    if (name.toLocaleLowerCase('en-US') === '.ds_store') continue;
    const entryPath = [...path, name];
    entries.push({ name, path: entryPath, kind: handle.kind });
    if (handle.kind === 'directory') entries.push(...await collectTrashEntries(handle, entryPath));
  }
  return entries;
}

async function updateTrashButton() {
  const button = document.querySelector('#emptyTrashButton');
  if (!button) return;
  if (!vaultHandle) {
    button.disabled = true;
    button.textContent = translate('trashButtonEmpty');
    return;
  }
  try {
    const trash = await vaultHandle.getDirectoryHandle(ARCHIVE_DIRECTORY_NAME, { create: true });
    const entries = await collectTrashEntries(trash);
    button.disabled = entries.length === 0;
    button.textContent = translate('trashButtonCount', { count: entries.length });
    button.title = entries.length === 0
      ? translate('trashEmptyTooltip')
      : translate(entries.length === 1 ? 'trashTooltipOne' : 'trashTooltipMany', { count: entries.length });
  } catch (error) {
    button.disabled = true;
    button.textContent = translate('trashButtonEmpty');
    showToast(translate('trashReadError', { details: error.message }));
  }
}

async function emptyTrash() {
  if (!vaultHandle) return;
  try {
    const trash = await vaultHandle.getDirectoryHandle(ARCHIVE_DIRECTORY_NAME, { create: true });
    const entries = await collectTrashEntries(trash);
    if (entries.length === 0) {
      await updateTrashButton();
      return;
    }

    const listing = document.querySelector('#trashListing');
    listing.replaceChildren(...entries.map((entry) => {
      const item = document.createElement('li');
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = entry.kind === 'directory' ? '📁' : '📄';
      const path = document.createElement('span');
      path.textContent = entry.path.join('/');
      item.append(icon, path);
      return item;
    }));
    document.querySelector('#trashConfirmCount').textContent = translate(
      entries.length === 1 ? 'trashConfirmOne' : 'trashConfirmMany',
      { count: entries.length }
    );
    trashDialog.returnValue = '';
    trashDialog.showModal();
    const confirmed = await new Promise((resolve) => {
      trashDialog.addEventListener('close', () => resolve(trashDialog.returnValue === 'confirm'), { once: true });
    });
    if (!confirmed) return;

    const topLevelEntries = [];
    for await (const [name, handle] of trash.entries()) topLevelEntries.push([name, handle.kind]);
    for (const [name, kind] of topLevelEntries) {
      await trash.removeEntry(name, { recursive: kind === 'directory' });
    }
    await updateTrashButton();
    showToast(translate(entries.length === 1 ? 'trashEmptiedOne' : 'trashEmptiedMany', { count: entries.length }));
  } catch (error) {
    showToast(translate('trashEmptyError', { details: error.message }));
    await updateTrashButton();
  }
}

function selectedFolderPath() {
  if (!currentProject) return [];
  if (!currentFolder || currentFolder === currentProject.handle) return [currentProject.name];
  return currentFolderPath.length ? currentFolderPath : [currentProject.name];
}

async function openNote(fileHandle, path, directoryHandle, initialView = 'preview') {
  const file = await fileHandle.getFile();
  const text = await file.text();
  await ensureNoteMetadata(directoryHandle, path.at(-1), file.lastModified);
  const metadata = await readFolderMetadata(directoryHandle);
  const noteMetadata = metadata.files[path.at(-1)] ?? {};
  activeNote = {
    handle: fileHandle,
    directoryHandle,
    filename: path.at(-1),
    name: path.at(-1).replace(/\.md$/i, ''),
    createdAt: noteMetadata.createdAt,
    modifiedAt: noteMetadata.modifiedAt
  };
  activeNotePath = path;
  renderEditor(text, initialView);
  setBreadcrumb(path);
}

function renderProject(project) {
  content.innerHTML = `<div class="empty-note"><div class="welcome-icon" aria-hidden="true">▰</div><h2>${escapeHtml(project.name)}</h2><p>${escapeHtml(translate('projectReadyDescription'))}</p><div class="empty-actions"><button class="button button-primary" type="button" id="emptyNewNote">${escapeHtml(translate('emptyNewNote'))}</button><button class="button button-secondary" type="button" id="emptyNewFolder">${escapeHtml(translate('emptyNewSubfolder'))}</button></div></div>`;
  document.querySelector('#emptyNewNote').addEventListener('click', () => openCreateDialog('note'));
  document.querySelector('#emptyNewFolder').addEventListener('click', () => openCreateDialog('folder'));
  setBreadcrumb([project.name]);
}

function renderFolder(name, path) {
  content.innerHTML = `<div class="empty-note"><div class="welcome-icon" aria-hidden="true">▱</div><h2>${escapeHtml(name)}</h2><p>${escapeHtml(translate('folderReadyDescription'))}</p><div class="empty-actions"><button class="button button-primary" type="button" id="emptyNewNote">${escapeHtml(translate('emptyNewNote'))}</button><button class="button button-secondary" type="button" id="emptyNewFolder">${escapeHtml(translate('emptyNewSubfolder'))}</button></div></div>`;
  document.querySelector('#emptyNewNote').addEventListener('click', () => openCreateDialog('note'));
  document.querySelector('#emptyNewFolder').addEventListener('click', () => openCreateDialog('folder'));
  setBreadcrumb(path);
}

function renderEmptyWorkspace() {
  content.innerHTML = `<div class="empty-note"><div class="welcome-icon" aria-hidden="true">✳</div><h2>${escapeHtml(translate('emptyWorkspaceTitle'))}</h2><p>${escapeHtml(translate('emptyWorkspaceDescription'))}</p><button class="button button-primary" type="button" id="emptyNewProject">${escapeHtml(translate('emptyNewProject'))}</button></div>`;
  document.querySelector('#emptyNewProject').addEventListener('click', () => openCreateDialog('project'));
  document.querySelector('#breadcrumb').textContent = translate('breadcrumbWorkspace');
}

function renderEditor(markdown, initialView = 'preview') {
  revokePreviewObjectUrls();
  const startInEditMode = initialView === 'edit';
  content.innerHTML = `
    <div class="editor-shell">
      <div class="editor-heading">
        <div class="editor-title"><h1>${escapeHtml(activeNote.name)}</h1><p>${escapeHtml(translate('noteFileType'))}<span class="note-timestamps" id="noteTimestamps"></span></p></div>
        <div class="editor-heading-actions">
          <div class="view-toggle" role="tablist" aria-label="${escapeHtml(translate('viewTabsLabel'))}">
            <button class="${startInEditMode ? 'selected' : ''}" type="button" role="tab" aria-selected="${startInEditMode}" data-view="edit">${escapeHtml(translate('editTab'))}</button>
            <button class="${startInEditMode ? '' : 'selected'}" type="button" role="tab" aria-selected="${!startInEditMode}" data-view="preview">${escapeHtml(translate('previewTab'))}</button>
          </div>
          <button class="button button-secondary export-pdf-button" type="button"${startInEditMode ? ' hidden' : ''}>${escapeHtml(translate('exportPdfButton'))}</button>
        </div>
      </div>
      <div class="editor-area">
        <div class="editor-workspace"${startInEditMode ? '' : ' hidden'}>
          <div class="editor-toolbar" role="toolbar" aria-label="${escapeHtml(translate('formattingToolbar'))}">
            <button type="button" data-command="bold" title="${escapeHtml(translate('formatBold'))}" aria-label="${escapeHtml(translate('formatBold'))}"><strong>B</strong></button>
            <button type="button" data-command="italic" title="${escapeHtml(translate('formatItalic'))}" aria-label="${escapeHtml(translate('formatItalic'))}"><em>I</em></button>
            <button type="button" data-command="strikeThrough" title="${escapeHtml(translate('formatStrike'))}" aria-label="${escapeHtml(translate('formatStrike'))}"><s>S</s></button>
            <button type="button" data-command="highlight" title="${escapeHtml(translate('formatHighlight'))}" aria-label="${escapeHtml(translate('formatHighlight'))}">H</button>
            <span class="toolbar-divider" aria-hidden="true"></span>
            <button type="button" data-command="heading1" title="${escapeHtml(translate('formatHeading1'))}" aria-label="${escapeHtml(translate('formatHeading1'))}">H1</button>
            <button type="button" data-command="heading2" title="${escapeHtml(translate('formatHeading2'))}" aria-label="${escapeHtml(translate('formatHeading2'))}">H2</button>
            <button type="button" data-command="heading3" title="${escapeHtml(translate('formatHeading3'))}" aria-label="${escapeHtml(translate('formatHeading3'))}">H3</button>
            <button type="button" data-command="unorderedList" title="${escapeHtml(translate('formatBullets'))}" aria-label="${escapeHtml(translate('formatBullets'))}">• ≡</button>
            <button type="button" data-command="orderedList" title="${escapeHtml(translate('formatNumbered'))}" aria-label="${escapeHtml(translate('formatNumbered'))}">1. ≡</button>
            <button type="button" data-command="checkList" title="${escapeHtml(translate('formatChecklist'))}" aria-label="${escapeHtml(translate('formatChecklist'))}">☑</button>
            <button type="button" data-command="table" title="${escapeHtml(translate('formatTable'))}" aria-label="${escapeHtml(translate('formatTable'))}"><svg class="toolbar-table-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="2.5" y="3" width="15" height="14" rx="1.5"/><path d="M2.5 7.5h15M2.5 12h15M7.5 7.5V17M12.5 7.5V17"/></svg></button>
            <button type="button" data-command="horizontalRule" title="${escapeHtml(translate('formatHorizontalRule'))}" aria-label="${escapeHtml(translate('formatHorizontalRule'))}"><svg class="toolbar-rule-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M3 10h14"/></svg></button>
            <button type="button" data-command="quote" title="${escapeHtml(translate('formatQuote'))}" aria-label="${escapeHtml(translate('formatQuote'))}">❞</button>
            <button type="button" data-command="link" title="${escapeHtml(translate('formatLink'))}" aria-label="${escapeHtml(translate('formatLink'))}"><svg class="toolbar-link-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9.5 14.5 14.5 9.5"/><path d="M7.4 16.6 5.6 18.4a4 4 0 0 1-5.7-5.7l5-5a4 4 0 0 1 5.7 0"/><path d="m16.6 7.4 1.8-1.8a4 4 0 1 1 5.7 5.7l-5 5a4 4 0 0 1-5.7 0"/></svg></button>
            <button type="button" data-command="timestamp" title="${escapeHtml(translate('insertDateTime'))}" aria-label="${escapeHtml(translate('insertDateTime'))}">◷</button>
            <button type="button" data-command="code" title="${escapeHtml(translate('formatInlineCode'))}" aria-label="${escapeHtml(translate('formatInlineCode'))}">&lt;/&gt;</button>
            <button type="button" data-command="codeBlock" title="${escapeHtml(translate('formatCodeBlock'))}" aria-label="${escapeHtml(translate('formatCodeBlock'))}">{ }</button>
            <span class="emoji-picker-anchor">
              <button type="button" class="emoji-picker-toggle" aria-expanded="false" aria-controls="emojiPicker" title="${escapeHtml(translate('emojiPicker'))}" aria-label="${escapeHtml(translate('emojiPicker'))}">☺</button>
              <div class="emoji-picker" id="emojiPicker" role="group" aria-label="${escapeHtml(translate('emojiPicker'))}" hidden>${['😀', '😃', '😄', '😁', '😅', '😂', '🥹', '😊', '😍', '🤔', '😎', '🙌', '👏', '👍', '👎', '🙏', '💪', '🎉', '✨', '🔥', '💡', '❤️', '💚', '✅', '❌', '⚠️', '⭐', '🚀', '📝', '📌', '📖', '🔖', '💵', '🗂️', '📅'].map((emoji) => `<button type="button" class="emoji-option" aria-label="${escapeHtml(`${translate('insertEmoji')} ${emoji}`)}" title="${emoji}" data-emoji="${emoji}">${emoji}</button>`).join('')}</div>
            </span>
            <button type="button" class="attach-file-button" title="${escapeHtml(translate('attachFile'))}" aria-label="${escapeHtml(translate('attachFile'))}">📎</button>
            <input class="attachment-file-input" type="file" multiple hidden>
          </div>
          <textarea class="markdown-editor" aria-label="${escapeHtml(translate('markdownEditorLabel'))}" spellcheck="false"></textarea>
        </div>
        <article class="markdown-preview"${startInEditMode ? ' hidden' : ''}></article>
      </div>
    </div>`;
  const editor = content.querySelector('.markdown-editor');
  const editorWorkspace = content.querySelector('.editor-workspace');
  const preview = content.querySelector('.markdown-preview');
  const exportPdfButton = content.querySelector('.export-pdf-button');
  const attachmentButton = content.querySelector('.attach-file-button');
  const attachmentInput = content.querySelector('.attachment-file-input');
  const note = activeNote;
  renderNoteTimestamps(note);
  editor.value = markdown;
  void updateMarkdownPreview(preview, markdown, note);
  editor.addEventListener('input', () => {
    setSaveState('saving', 'saveUnsaved');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNote(editor.value, note), 450);
  });
  preview.addEventListener('change', (event) => {
    const checkbox = event.target instanceof HTMLInputElement ? event.target : null;
    if (!checkbox?.matches('input[data-task-index]')) return;
    if (!preview.contains(checkbox)) return;
    const lines = editor.value.split(/\r?\n/);
    const taskLines = lines.map((line, index) => ({ line, index })).filter(({ line }) => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(line));
    const taskIndex = Array.from(preview.querySelectorAll('input[data-task-index]')).indexOf(checkbox);
    const lineIndex = taskLines[taskIndex]?.index;
    const task = lineIndex === undefined ? null : lines[lineIndex].match(/^(\s*[-*+]\s+\[)[ xX](\]\s+.*)$/);
    if (!task) return;
    lines[lineIndex] = `${task[1]}${checkbox.checked ? 'x' : ' '}${task[2]}`;
    editor.value = lines.join('\n');
    setSaveState('saving', 'saveUnsaved');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveNote(editor.value, note), 450);
  });
  editor.addEventListener('paste', (event) => handleImagePaste(event, editor, note));
  let attachmentSelection = null;
  attachmentButton.addEventListener('mousedown', (event) => event.preventDefault());
  attachmentButton.addEventListener('click', () => {
    attachmentSelection = { start: editor.selectionStart, end: editor.selectionEnd };
    attachmentInput.click();
  });
  attachmentInput.addEventListener('change', () => {
    const files = Array.from(attachmentInput.files ?? []);
    attachmentInput.value = '';
    if (files.length && attachmentSelection) {
      void attachFiles(files, editor, note, attachmentSelection);
    }
  });
  const emojiPicker = content.querySelector('.emoji-picker');
  const emojiPickerToggle = content.querySelector('.emoji-picker-toggle');
  content.querySelectorAll('.editor-toolbar [data-command]').forEach((button) => {
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => applyEditorCommand(editor, button.dataset.command));
  });
  emojiPickerToggle.addEventListener('mousedown', (event) => event.preventDefault());
  emojiPickerToggle.addEventListener('click', () => {
    emojiPicker.hidden = !emojiPicker.hidden;
    emojiPickerToggle.setAttribute('aria-expanded', String(!emojiPicker.hidden));
  });
  emojiPicker.addEventListener('mousedown', (event) => {
    if (event.target instanceof HTMLButtonElement) event.preventDefault();
  });
  emojiPicker.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-emoji]') : null;
    if (!(button instanceof HTMLButtonElement)) return;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    editor.focus();
    editor.setRangeText(button.dataset.emoji, start, end, 'end');
    emojiPicker.hidden = true;
    emojiPickerToggle.setAttribute('aria-expanded', 'false');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  content.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => {
    const isPreview = button.dataset.view === 'preview';
    content.querySelectorAll('[data-view]').forEach((tab) => {
      const selected = tab === button;
      tab.classList.toggle('selected', selected);
      tab.setAttribute('aria-selected', String(selected));
    });
    editorWorkspace.hidden = isPreview;
    preview.hidden = !isPreview;
    exportPdfButton.hidden = !isPreview;
    if (isPreview) void updateMarkdownPreview(preview, editor.value, note);
  }));
  exportPdfButton.addEventListener('click', async () => {
    try {
      await updateMarkdownPreview(preview, editor.value, note);
      window.print();
    } catch (error) {
      showToast(translate('exportPdfFailed', { details: error.message }));
    }
  });
}

function applyEditorCommand(editor, command) {
  editor.focus();
  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  const selected = editor.value.slice(start, end);
  const selectedOrHint = selected || translate('formatSelectionHint');
  let replacement = selectedOrHint;
  let selectionStart = start;
  let selectionEnd = start;
  let replacementStart = start;
  let replacementEnd = end;
  const wrapSelection = (before, after = before) => {
    const leadingBreak = selected.match(/^[\r\n]+/)?.[0] ?? '';
    const trailingBreak = selected.match(/[\r\n]+$/)?.[0] ?? '';
    const coreStart = leadingBreak.length;
    const coreEnd = selected.length - trailingBreak.length;
    const core = selected.slice(coreStart, coreEnd);
    const coreOrHint = core || selectedOrHint;
    const isWrapped = core.startsWith(before) && core.endsWith(after) && core.length >= before.length + after.length;
    const wrappedCore = isWrapped
      ? core.slice(before.length, core.length - after.length)
      : `${before}${coreOrHint}${after}`;
    replacement = `${leadingBreak}${wrappedCore}${trailingBreak}`;
    const contentStart = leadingBreak.length + (isWrapped ? 0 : before.length);
    selectionStart = start + contentStart;
    selectionEnd = selectionStart + (isWrapped ? wrappedCore.length : coreOrHint.length);
  };
  if (command === 'timestamp') {
    replacement = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
    selectionStart = start + replacement.length;
    selectionEnd = selectionStart;
  } else if (command === 'bold') wrapSelection('**');
  else if (command === 'italic') wrapSelection('*');
  else if (command === 'strikeThrough') wrapSelection('~~');
  else if (command === 'highlight') wrapSelection('==');
  else if (command === 'code') wrapSelection('`');
  else if (command === 'codeBlock') {
    const lineStart = editor.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const nextNewline = editor.value.indexOf('\n', end);
    const lineEnd = nextNewline === -1 ? editor.value.length : nextNewline;
    const code = editor.value.slice(lineStart, lineEnd) || translate('formatSelectionHint');
    replacement = `\`\`\`\n${code}\n\`\`\``;
    replacementStart = lineStart;
    replacementEnd = lineEnd;
    selectionStart = lineStart + 4;
    selectionEnd = selectionStart + code.length;
  }
  else if (command === 'table') {
    const rowCount = getTableDimension(translate('formatTableRowsPrompt'), '3', 2);
    if (rowCount === null) return;
    const columnCount = getTableDimension(translate('formatTableColumnsPrompt'), '3', 1);
    if (columnCount === null) return;
    const headers = Array.from({ length: columnCount }, (_value, index) => `${translate('tableHeader')} ${index + 1}`);
    const headerRow = `| ${headers.join(' | ')} |`;
    const separatorRow = `| ${headers.map(() => '---').join(' | ')} |`;
    const bodyRows = Array.from({ length: rowCount - 1 }, () => `| ${headers.map(() => translate('tableCell')).join(' | ')} |`);
    const before = start > 0 && editor.value[start - 1] !== '\n' ? '\n\n' : '';
    const after = end < editor.value.length && editor.value[end] !== '\n' ? '\n\n' : '';
    replacement = `${before}${[headerRow, separatorRow, ...bodyRows].join('\n')}${after}`;
    replacementStart = start;
    replacementEnd = end;
    selectionStart = start + before.length + 2;
    selectionEnd = selectionStart + headers[0].length;
  }
  else if (command === 'horizontalRule') {
    const before = start > 0 && editor.value[start - 1] !== '\n' ? '\n\n' : '';
    const after = end < editor.value.length && editor.value[end] !== '\n' ? '\n\n' : '';
    replacement = `${before}---${after}`;
    replacementStart = start;
    replacementEnd = end;
    selectionStart = start + before.length + 3;
    selectionEnd = selectionStart;
  }
  else if (command === 'link') {
    const url = window.prompt(translate('formatLinkPrompt'), 'https://');
    if (!url || !/^(https?:\/\/|mailto:)/i.test(url)) return;
    replacement = `[${selectedOrHint}](${url})`;
    selectionStart = start + 1;
    selectionEnd = selectionStart + selectedOrHint.length;
  } else if (['heading', 'heading1', 'heading2', 'heading3', 'unorderedList', 'orderedList', 'checkList', 'quote'].includes(command)) {
    const lineStart = editor.value.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const nextNewline = editor.value.indexOf('\n', end);
    const lineEnd = nextNewline === -1 ? editor.value.length : nextNewline;
    const selectedLines = editor.value.slice(lineStart, lineEnd);
    const headingLevel = command === 'heading' ? 2 : command.startsWith('heading') ? Number(command.slice(-1)) : 0;
    const prefix = headingLevel ? `${'#'.repeat(headingLevel)} ` : command === 'unorderedList' ? '- ' : command === 'orderedList' ? '1. ' : command === 'checkList' ? '- [ ] ' : '> ';
    const pattern = headingLevel ? /^#{1,3} / : command === 'unorderedList' ? /^- (?!\[[ xX]\] )/ : command === 'orderedList' ? /^\d+\. / : command === 'checkList' ? /^- \[[ xX]\] / : /^> /;
    replacement = selectedLines.split('\n').map((line) => pattern.test(line) ? line.replace(pattern, '') : `${prefix}${line}`).join('\n');
    replacementStart = lineStart;
    replacementEnd = lineEnd;
    selectionStart = lineStart;
    selectionEnd = lineStart + replacement.length;
  } else {
    return;
  }
  editor.setRangeText(replacement, replacementStart, replacementEnd, 'select');
  editor.setSelectionRange(selectionStart, selectionEnd);
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

function getTableDimension(message, defaultValue, minimum) {
  const input = window.prompt(message, defaultValue);
  if (input === null) return null;
  const value = Number(input.trim());
  if (!Number.isInteger(value) || value < minimum || value > 50) {
    showToast(translate('tableDimensionInvalid', { minimum, maximum: 50 }));
    return null;
  }
  return value;
}

async function saveNote(text, note = activeNote) {
  if (!note) return false;
  try {
    await writeFile(note.handle, text);
    note.modifiedAt = new Date().toISOString();
    await setNoteMetadata(note.directoryHandle, note.filename, undefined, note.modifiedAt);
    try {
      await removeUnreferencedImages(note.directoryHandle);
    } catch (error) {
      showToast(translate('unusedImageCleanupError', { details: error.message }));
    }
    if (activeNote === note) renderNoteTimestamps(note);
    setSaveState('saved', 'saveSaved');
    return true;
  } catch (error) {
    setSaveState('error', 'saveFailed');
    showToast(translate('saveFailedDetails', { details: error.message }));
    return false;
  }
}

function renderNoteTimestamps(note) {
  const timestamp = document.querySelector('#noteTimestamps');
  if (!timestamp || !note) return;
  const format = (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? translate('unknownDate') : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  };
  timestamp.textContent = ` · ${translate('timestampCreated', { date: format(note.createdAt) })} · ${translate('timestampModified', { date: format(note.modifiedAt) })}`;
}

async function writeFile(handle, text) {
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
}

async function ensureFolderMetadata(directoryHandle, createdAt = new Date().toISOString()) {
  await updateFolderMetadata(directoryHandle, (metadata) => {
    if (!metadata.createdAt) metadata.createdAt = createdAt;
    return metadata;
  });
}

async function ensureNoteMetadata(directoryHandle, filename, fileLastModified) {
  const fallbackTimestamp = new Date(fileLastModified || Date.now()).toISOString();
  await updateFolderMetadata(directoryHandle, (metadata) => {
    const note = metadata.files[filename] && typeof metadata.files[filename] === 'object' ? metadata.files[filename] : null;
    if (!note) metadata.files[filename] = { createdAt: fallbackTimestamp, modifiedAt: fallbackTimestamp };
    return metadata;
  });
}

async function setNoteMetadata(directoryHandle, filename, createdAt, modifiedAt) {
  await updateFolderMetadata(directoryHandle, (metadata) => {
    const previous = metadata.files[filename] && typeof metadata.files[filename] === 'object' ? metadata.files[filename] : {};
    metadata.files[filename] = {
      createdAt: previous.createdAt || createdAt || new Date().toISOString(),
      modifiedAt: modifiedAt || previous.modifiedAt || createdAt || new Date().toISOString()
    };
    return metadata;
  });
}

async function readFolderMetadata(directoryHandle) {
  let fileHandle;
  try {
    fileHandle = await directoryHandle.getFileHandle(FOLDER_METADATA_FILENAME);
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
    return { version: 1, createdAt: null, files: {}, noteOrder: [] };
  }
  try {
    const contents = await (await fileHandle.getFile()).text();
    const metadata = JSON.parse(contents);
    return {
      version: 1,
      createdAt: typeof metadata.createdAt === 'string' ? metadata.createdAt : null,
      files: metadata.files && typeof metadata.files === 'object' && !Array.isArray(metadata.files) ? metadata.files : {},
      noteOrder: Array.isArray(metadata.noteOrder) ? metadata.noteOrder.filter((name) => typeof name === 'string') : []
    };
  } catch {
    return { version: 1, createdAt: null, files: {}, noteOrder: [] };
  }
}

function updateFolderMetadata(directoryHandle, update) {
  const previousWrite = folderMetadataWrites.get(directoryHandle) ?? Promise.resolve();
  const nextWrite = previousWrite.catch(() => {}).then(async () => {
    const metadata = await readFolderMetadata(directoryHandle);
    const updated = update(metadata);
    const fileHandle = await directoryHandle.getFileHandle(FOLDER_METADATA_FILENAME, { create: true });
    await writeFile(fileHandle, `${JSON.stringify(updated, null, 2)}\n`);
  });
  folderMetadataWrites.set(directoryHandle, nextWrite);
  return nextWrite;
}

async function removeNoteMetadata(directoryHandle, filename) {
  await updateFolderMetadata(directoryHandle, (metadata) => {
    delete metadata.files[filename];
    metadata.noteOrder = metadata.noteOrder.filter((name) => name !== filename);
    return metadata;
  });
}

async function entryExists(directory, name) {
  for await (const [entryName] of directory.entries()) {
    if (entryName.toLocaleLowerCase('de') === name.toLocaleLowerCase('de')) return true;
  }
  return false;
}

async function entryExistsExcept(directory, name, excludedName) {
  for await (const [entryName] of directory.entries()) {
    if (entryName !== excludedName && entryName.toLocaleLowerCase('de') === name.toLocaleLowerCase('de')) return true;
  }
  return false;
}

async function temporaryEntryName(parent) {
  let name;
  do {
    name = `__notizraum_rename_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  } while (await entryExists(parent, name));
  return name;
}

function setSaveState(state, label) {
  saveState.className = `save-state ${state}`;
  saveState.dataset.messageKey = label;
  if (state === 'saved' && label === 'saveReady') {
    saveState.hidden = true;
    saveState.textContent = '';
    return;
  }
  saveState.hidden = false;
  saveState.textContent = translate(label);
}

function setBreadcrumb(path) {
  const breadcrumb = document.querySelector('#breadcrumb');
  breadcrumb.replaceChildren();
  const isCurrentNotePath = activeNote && pathKey(activeNotePath) === pathKey(path);
  path.forEach((part, index) => {
    if (index > 0) {
      const separator = document.createElement('span');
      separator.className = 'crumb-separator';
      separator.textContent = '/';
      breadcrumb.append(separator);
    }
    const isCurrent = index === path.length - 1;
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `breadcrumb-link${isCurrent ? ' current' : ''}`;
    if (isCurrent) item.setAttribute('aria-current', 'page');
    item.addEventListener('click', () => { void navigateToPath(path, index, isCurrentNotePath); });
    item.textContent = part.replace(/\.md$/i, '');
    breadcrumb.append(item);
  });
}

async function navigateToPath(path, index, isNotePath) {
  const project = projects.find((entry) => entry.name === path[0]);
  if (!project) return;
  currentProject = project;
  activeNote = null;
  activeNotePath = [];

  if (index === 0) {
    currentFolder = project.handle;
    currentFolderParent = vaultHandle;
    currentFolderPath = [project.name];
    expandedPaths.add(pathKey(currentFolderPath));
    renderProject(project);
  } else if (isNotePath && index === path.length - 1) {
    const notePath = path.slice(0, index + 1);
    const noteParentPath = notePath.slice(0, -1);
    const directory = await resolveDirectoryPath(project.handle, noteParentPath.slice(1));
    currentFolder = directory;
    currentFolderPath = noteParentPath;
    currentFolderParent = noteParentPath.length > 1
      ? await resolveDirectoryPath(project.handle, noteParentPath.slice(1, -1))
      : vaultHandle;
    for (let depth = 1; depth <= noteParentPath.length; depth++) expandedPaths.add(pathKey(noteParentPath.slice(0, depth)));
    const fileHandle = await directory.getFileHandle(notePath.at(-1));
    await openNote(fileHandle, notePath, directory);
  } else {
    const folderPath = path.slice(0, index + 1);
    currentFolder = await resolveDirectoryPath(project.handle, folderPath.slice(1));
    currentFolderParent = folderPath.length > 1
      ? await resolveDirectoryPath(project.handle, folderPath.slice(1, -1))
      : vaultHandle;
    currentFolderPath = folderPath;
    for (let depth = 1; depth <= folderPath.length; depth++) expandedPaths.add(pathKey(folderPath.slice(0, depth)));
    renderFolder(folderPath.at(-1), folderPath);
  }

  await renderTree();
  updateControls();
}

function updateControls() {
  const folderButton = document.querySelector('#newFolderButton');
  folderButton.disabled = !currentProject;
  document.querySelector('#newFolderLabel').textContent = translate(currentFolderPath.length > 1 ? 'newSubfolderButton' : 'newFolderButton');
  document.querySelector('#newNoteButton').disabled = !currentProject;
  const deleteButton = document.querySelector('#deleteItemButton');
  deleteButton.disabled = !currentProject || (!activeNote && currentFolderPath.length === 0);
  deleteButton.textContent = translate(activeNote
    ? 'deleteNoteButton'
    : currentFolderPath.length > 1 ? 'deleteFolderButton' : currentProject ? 'deleteProjectButton' : 'deleteButton');
  document.querySelector('#renameItemButton').disabled = !currentProject || (!activeNote && currentFolderPath.length === 0);
}

function translateItemType(kind) {
  const key = kind === 'note' ? 'itemTypeNote' : kind === 'folder' ? 'itemTypeFolder' : 'itemTypeProject';
  return translate(key);
}

async function renameSelectedItem() {
  const note = activeNote;
  const kind = note ? 'note' : currentFolderPath.length > 1 ? 'folder' : currentProject ? 'project' : null;
  if (!kind) return;
  openRenameDialog(kind);
}

async function renameItem(kind, submittedName) {
  const note = kind === 'note' ? activeNote : null;
  let parent;
  let oldName;
  let newName;
  if (note) {
    parent = note.directoryHandle;
    oldName = note.filename;
    newName = submittedName.toLowerCase().endsWith('.md') ? submittedName : `${submittedName}.md`;
  } else if (kind === 'project') {
    parent = vaultHandle;
    oldName = currentProject.name;
    newName = submittedName;
  } else {
    parent = currentFolderParent;
    oldName = currentFolderPath.at(-1);
    newName = submittedName;
  }

  if (!newName) {
    showCreateError(translate('validNameRequired'));
    return;
  }
  if (newName === oldName) {
    createDialog.close();
    return;
  }
  if (kind === 'folder' && HIDDEN_DIRECTORY_NAMES.has(newName.toLocaleLowerCase('en-US'))) {
    showCreateError(translate('reservedFolderName'));
    return;
  }
  if (await entryExistsExcept(parent, newName, oldName)) {
    showCreateError(translate('duplicateEntry', { name: newName }));
    return;
  }

  try {
    if (note && saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      const editor = content.querySelector('.markdown-editor');
      if (!await saveNote(editor?.value ?? '', note)) throw new Error(translate('unsavedChangesError'));
    }
    const oldPath = note ? activeNotePath : [...currentFolderPath];
    const newPath = [...oldPath.slice(0, -1), newName];
    if (note) {
      const handle = await parent.getFileHandle(oldName);
      await renameFileEntry(parent, handle, oldName, newName);
      await renameNoteMetadata(parent, oldName, newName, note.createdAt, note.modifiedAt);
    } else {
      const handle = await parent.getDirectoryHandle(oldName);
      await renameDirectoryEntry(parent, handle, oldName, newName);
      if (kind === 'project') {
        try {
          const order = await readProjectOrder();
          const renamedIndex = order.indexOf(oldName);
          if (renamedIndex >= 0) {
            order[renamedIndex] = newName;
            await saveProjectOrder(order);
          }
        } catch (error) {
          showToast(translate('projectOrderRenameWarning', { details: error.message }));
        }
      }
      updateExpandedPaths(oldPath, newPath);
      for (let depth = 1; depth <= newPath.length; depth++) expandedPaths.add(pathKey(newPath.slice(0, depth)));
    }

    await refreshProjects();
    currentProject = projects.find((project) => project.name === (kind === 'project' ? newName : newPath[0])) ?? null;
    if (!currentProject) throw new Error(translate('renamedProjectMissing'));

    if (note) {
      const noteParentPath = newPath.slice(0, -1);
      currentFolder = await resolveDirectoryPath(currentProject.handle, noteParentPath.slice(1));
      currentFolderParent = noteParentPath.length > 1
        ? await resolveDirectoryPath(currentProject.handle, noteParentPath.slice(1, -1))
        : vaultHandle;
      currentFolderPath = noteParentPath;
      const fileHandle = await currentFolder.getFileHandle(newName);
      await openNote(fileHandle, newPath, currentFolder);
    } else {
      currentFolderPath = newPath;
      currentFolder = newPath.length > 1
        ? await resolveDirectoryPath(currentProject.handle, newPath.slice(1))
        : currentProject.handle;
      currentFolderParent = newPath.length > 1
        ? await resolveDirectoryPath(currentProject.handle, newPath.slice(1, -1))
        : vaultHandle;
      activeNote = null;
      activeNotePath = [];
      if (kind === 'project') rememberLastProject(currentProject);
      if (kind === 'project') renderProject(currentProject);
      else renderFolder(newName, newPath);
    }

    await renderTree();
    updateControls();
    createDialog.close();
    showToast(translate('renamedItem', { itemType: translateItemType(kind) }));
  } catch (error) {
    showCreateError(translate('renameItemError', { itemType: translateItemType(kind), details: error.message }));
  }
}

async function renameFileEntry(parent, handle, oldName, newName) {
  if (oldName !== newName && oldName.toLocaleLowerCase('de') === newName.toLocaleLowerCase('de')) {
    const temporaryName = await temporaryEntryName(parent);
    const originalFile = await handle.getFile();
    let originalRemoved = false;
    let destinationCreated = false;
    try {
      const temporaryHandle = await parent.getFileHandle(temporaryName, { create: true });
      await writeFile(temporaryHandle, originalFile);
      await parent.removeEntry(oldName);
      originalRemoved = true;
      const destinationHandle = await parent.getFileHandle(newName, { create: true });
      destinationCreated = true;
      await writeFile(destinationHandle, originalFile);
      await parent.removeEntry(temporaryName);
      return;
    } catch (error) {
      if (originalRemoved) {
        try {
          if (destinationCreated) await parent.removeEntry(newName);
          const restoredHandle = await parent.getFileHandle(oldName, { create: true });
          const temporaryHandle = await parent.getFileHandle(temporaryName);
          await writeFile(restoredHandle, await temporaryHandle.getFile());
          await parent.removeEntry(temporaryName);
        } catch {}
      } else {
        try { await parent.removeEntry(temporaryName); } catch {}
      }
      throw error;
    }
  }

  const file = await handle.getFile();
  const newHandle = await parent.getFileHandle(newName, { create: true });
  try {
    await writeFile(newHandle, file);
    await parent.removeEntry(oldName);
  } catch (error) {
    if (newName !== oldName) {
      try { await parent.removeEntry(newName); } catch {}
    }
    throw error;
  }
}

async function moveFileEntry(sourceParent, destinationParent, handle, name) {
  const file = await handle.getFile();
  const destinationHandle = await destinationParent.getFileHandle(name, { create: true });
  try {
    await writeFile(destinationHandle, file);
    await sourceParent.removeEntry(name);
  } catch (error) {
    try { await destinationParent.removeEntry(name); } catch {}
    throw error;
  }
}

async function renameDirectoryEntry(parent, handle, oldName, newName) {
  if (oldName !== newName && oldName.toLocaleLowerCase('de') === newName.toLocaleLowerCase('de')) {
    const temporaryName = await temporaryEntryName(parent);
    let originalRemoved = false;
    let destinationCreated = false;
    try {
      const temporaryDirectory = await parent.getDirectoryHandle(temporaryName, { create: true });
      await copyDirectoryContents(handle, temporaryDirectory);
      await parent.removeEntry(oldName, { recursive: true });
      originalRemoved = true;
      const destination = await parent.getDirectoryHandle(newName, { create: true });
      destinationCreated = true;
      const stagedDirectory = await parent.getDirectoryHandle(temporaryName);
      await copyDirectoryContents(stagedDirectory, destination);
      await parent.removeEntry(temporaryName, { recursive: true });
      return;
    } catch (error) {
      if (originalRemoved) {
        try {
          if (destinationCreated) await parent.removeEntry(newName, { recursive: true });
          const restoredDirectory = await parent.getDirectoryHandle(oldName, { create: true });
          const stagedDirectory = await parent.getDirectoryHandle(temporaryName);
          await copyDirectoryContents(stagedDirectory, restoredDirectory);
          await parent.removeEntry(temporaryName, { recursive: true });
        } catch {}
      } else {
        try { await parent.removeEntry(temporaryName, { recursive: true }); } catch {}
      }
      throw error;
    }
  }

  const destination = await parent.getDirectoryHandle(newName, { create: true });
  try {
    await copyDirectoryContents(handle, destination);
    await parent.removeEntry(oldName, { recursive: true });
  } catch (error) {
    try { await parent.removeEntry(newName, { recursive: true }); } catch {}
    throw error;
  }
}

async function moveDirectoryEntry(sourceParent, destinationParent, handle, name) {
  const destination = await destinationParent.getDirectoryHandle(name, { create: true });
  try {
    await copyDirectoryContents(handle, destination);
    await sourceParent.removeEntry(name, { recursive: true });
  } catch (error) {
    try { await destinationParent.removeEntry(name, { recursive: true }); } catch {}
    throw error;
  }
}

async function copyDirectoryContentsExcludingMetadata(source, destination) {
  for await (const [name, handle] of source.entries()) {
    if (name === FOLDER_METADATA_FILENAME) continue;
    if (handle.kind === 'directory') {
      const child = await destination.getDirectoryHandle(name, { create: true });
      await copyDirectoryContentsExcludingMetadata(handle, child);
    } else {
      const file = await handle.getFile();
      const copy = await destination.getFileHandle(name, { create: true });
      await writeFile(copy, file);
    }
  }
}

async function moveFolderToTrash(sourceParent, trash, sourceHandle, name) {
  const destination = await trash.getDirectoryHandle(name, { create: true });
  try {
    await copyDirectoryContentsExcludingMetadata(sourceHandle, destination);
    await sourceParent.removeEntry(name, { recursive: true });
  } catch (error) {
    try { await trash.removeEntry(name, { recursive: true }); } catch {}
    throw error;
  }
}

async function copyDirectoryContents(source, destination) {
  for await (const [name, handle] of source.entries()) {
    if (handle.kind === 'directory') {
      const child = await destination.getDirectoryHandle(name, { create: true });
      await copyDirectoryContents(handle, child);
    } else {
      const file = await handle.getFile();
      const copy = await destination.getFileHandle(name, { create: true });
      await writeFile(copy, file);
    }
  }
}

async function moveTreeEntry(source, destination) {
  if (!source || !['folder', 'note'].includes(source.kind) || !Array.isArray(source.path) || source.path.length < 2) return;
  if (!destination || !['project', 'folder'].includes(destination.kind) || !Array.isArray(destination.path)) return;
  if (pathKey(source.path) === pathKey(destination.path)) return;
  if (source.kind === 'folder' && isPathPrefix(source.path, destination.path)) {
    showToast(translate('moveFolderIntoItself'));
    return;
  }

  const sourceProject = projects.find((project) => project.name === source.path[0]);
  const destinationProject = projects.find((project) => project.name === destination.path[0]);
  if (!sourceProject || !destinationProject) return;
  const sourceParentPath = source.path.slice(0, -1);
  if (pathKey(sourceParentPath) === pathKey(destination.path)) return;

  let metadataWarning = null;
  try {
    const sourceParent = await resolveDirectoryPath(sourceProject.handle, sourceParentPath.slice(1));
    const destinationDirectory = destination.kind === 'project'
      ? destinationProject.handle
      : await resolveDirectoryPath(destinationProject.handle, destination.path.slice(1));
    const name = source.path.at(-1);
    if (await entryExists(destinationDirectory, name)) {
      showToast(translate('duplicateTargetEntry', { name }));
      return;
    }

    const isNote = source.kind === 'note';
    const sourceHandle = isNote
      ? await sourceParent.getFileHandle(name)
      : await sourceParent.getDirectoryHandle(name);
    const wasActiveNote = activeNote && pathKey(activeNotePath) === pathKey(source.path);
    const activeNoteWasInside = activeNote && source.kind === 'folder' && isPathPrefix(source.path, activeNotePath);
    const selectedFolderWasInside = !activeNote && source.kind === 'folder' && isPathPrefix(source.path, currentFolderPath);

    if ((wasActiveNote || activeNoteWasInside) && saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      const editor = content.querySelector('.markdown-editor');
      if (!await saveNote(editor?.value ?? '', activeNote)) throw new Error(translate('unsavedChangesError'));
    }

    let noteMetadata = null;
    let noteFile = null;
    if (isNote) {
      noteFile = await sourceHandle.getFile();
      await ensureNoteMetadata(sourceParent, name, noteFile.lastModified);
      noteMetadata = (await readFolderMetadata(sourceParent)).files[name] ?? {};
      const targetHandle = await destinationDirectory.getFileHandle(name, { create: true });
      try {
        await writeFile(targetHandle, noteFile);
        await sourceParent.removeEntry(name);
      } catch (error) {
        try { await destinationDirectory.removeEntry(name); } catch {}
        throw error;
      }
      try {
        await setNoteMetadata(destinationDirectory, name, noteMetadata.createdAt, noteMetadata.modifiedAt);
        await removeNoteMetadata(sourceParent, name);
      } catch (error) {
        metadataWarning = translate('noteMetadataMoveWarning', { details: error.message });
      }
    } else {
      const targetHandle = await destinationDirectory.getDirectoryHandle(name, { create: true });
      try {
        await copyDirectoryContents(sourceHandle, targetHandle);
        await sourceParent.removeEntry(name, { recursive: true });
      } catch (error) {
        try { await destinationDirectory.removeEntry(name, { recursive: true }); } catch {}
        throw error;
      }
    }

    const newEntryPath = [...destination.path, name];
    if (!isNote) updateExpandedPaths(source.path, newEntryPath);
    for (let depth = 1; depth <= destination.path.length; depth++) expandedPaths.add(pathKey(destination.path.slice(0, depth)));
    await refreshProjects();

    if (wasActiveNote || activeNoteWasInside) {
      const nextNotePath = replacePathPrefix(activeNoteWasInside ? activeNotePath : source.path, source.path, newEntryPath);
      currentProject = projects.find((project) => project.name === nextNotePath[0]) ?? destinationProject;
      currentFolderPath = nextNotePath.slice(0, -1);
      currentFolder = await resolveDirectoryPath(currentProject.handle, currentFolderPath.slice(1));
      currentFolderParent = currentFolderPath.length > 1
        ? await resolveDirectoryPath(currentProject.handle, currentFolderPath.slice(1, -1))
        : vaultHandle;
      const noteHandle = await currentFolder.getFileHandle(nextNotePath.at(-1));
      await openNote(noteHandle, nextNotePath, currentFolder);
    } else if (selectedFolderWasInside) {
      const nextFolderPath = replacePathPrefix(currentFolderPath, source.path, newEntryPath);
      currentProject = projects.find((project) => project.name === nextFolderPath[0]) ?? destinationProject;
      currentFolderPath = nextFolderPath;
      currentFolder = await resolveDirectoryPath(currentProject.handle, nextFolderPath.slice(1));
      currentFolderParent = await resolveDirectoryPath(currentProject.handle, nextFolderPath.slice(1, -1));
      activeNote = null;
      activeNotePath = [];
      renderFolder(nextFolderPath.at(-1), nextFolderPath);
    } else {
      if (currentProject) currentProject = projects.find((project) => project.name === currentProject.name) ?? null;
      await renderTree();
    }
    updateControls();
    showToast(metadataWarning ?? translate(isNote ? 'movedNote' : 'movedFolder'));
  } catch (error) {
    showToast(translate('treeMoveError', { details: error.message }));
  }
}

function isPathPrefix(prefix, path) {
  return prefix.length <= path.length && prefix.every((part, index) => part === path[index]);
}

function replacePathPrefix(path, oldPrefix, newPrefix) {
  return [...newPrefix, ...path.slice(oldPrefix.length)];
}

async function resolveDirectoryPath(root, path) {
  let directory = root;
  for (const part of path) directory = await directory.getDirectoryHandle(part);
  return directory;
}

function updateExpandedPaths(oldPath, newPath) {
  const oldPrefix = pathKey(oldPath);
  const newPrefix = pathKey(newPath);
  const matchingPaths = [...expandedPaths].filter((expandedPath) => expandedPath === oldPrefix || expandedPath.startsWith(`${oldPrefix}\u0000`));
  for (const expandedPath of matchingPaths) expandedPaths.delete(expandedPath);
  for (const expandedPath of matchingPaths) {
    expandedPaths.add(expandedPath === oldPrefix ? newPrefix : `${newPrefix}${expandedPath.slice(oldPrefix.length)}`);
  }
}

async function renameNoteMetadata(directoryHandle, oldName, newName, createdAt, modifiedAt) {
  await updateFolderMetadata(directoryHandle, (metadata) => {
    const previous = metadata.files[oldName] && typeof metadata.files[oldName] === 'object'
      ? metadata.files[oldName]
      : { createdAt, modifiedAt };
    delete metadata.files[oldName];
    metadata.files[newName] = previous;
    metadata.noteOrder = metadata.noteOrder.map((name) => name === oldName ? newName : name);
    return metadata;
  });
}

async function deleteSelectedItem() {
  let parent;
  let name;
  let kind;
  let path;
  if (activeNote) {
    parent = activeNote.directoryHandle;
    name = activeNotePath.at(-1);
    kind = 'note';
    path = activeNotePath;
  } else if (currentProject && currentFolderPath.length === 1) {
    parent = vaultHandle;
    name = currentProject.name;
    kind = 'project';
    path = [currentProject.name];
  } else if (currentProject && currentFolderPath.length > 1) {
    parent = currentFolderParent;
    name = currentFolderPath.at(-1);
    kind = 'folder';
    path = currentFolderPath;
  } else return;

  if (!parent || !name) {
    showToast(translate('selectedEntryMissing'));
    return;
  }

  const confirmKey = kind === 'note' ? 'deleteNoteConfirm' : kind === 'folder' ? 'deleteFolderConfirm' : 'deleteProjectConfirm';
  let archiveNotice = '';
  const eyebrowKey = kind === 'note' ? 'deleteNoteEyebrow' : kind === 'folder' ? 'deleteFolderEyebrow' : 'deleteProjectEyebrow';
  const displayName = kind === 'note' ? name.replace(/\.md$/i, '') : name;
  const contentsWarning = document.querySelector('#deleteEntryContentsWarning');
  document.querySelector('#deleteEntryEyebrow').textContent = translate(eyebrowKey);
  document.querySelector('#deleteEntryDialogTitle').textContent = translate(confirmKey, { name: displayName });
  contentsWarning.textContent = kind === 'note' ? '' : translate('deleteContentsWarning');
  contentsWarning.hidden = kind === 'note';
  document.querySelector('#deleteEntryTrashNotice').textContent = translate('trashNotice');
  document.querySelector('#confirmDeleteEntryButton').textContent = translate(
    kind === 'note' ? 'deleteNoteButton' : kind === 'folder' ? 'deleteFolderButton' : 'deleteProjectButton'
  );
  deleteEntryDialog.returnValue = '';
  deleteEntryDialog.showModal();
  const confirmed = await new Promise((resolve) => {
    deleteEntryDialog.addEventListener('close', () => resolve(deleteEntryDialog.returnValue === 'confirm'), { once: true });
  });
  if (!confirmed) return;

  try {
    if (activeNote && saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      const editor = content.querySelector('.markdown-editor');
      if (!await saveNote(editor?.value ?? '', activeNote)) throw new Error(translate('unsavedChangesError'));
    }
    const archiveDirectory = await vaultHandle.getDirectoryHandle(ARCHIVE_DIRECTORY_NAME, { create: true });
    if (await entryExists(archiveDirectory, name)) {
      throw new Error(translate('archiveNameCollision', { name }));
    }
    if (kind === 'note') {
      const sourceHandle = await parent.getFileHandle(name);
      const sourceFile = await sourceHandle.getFile();
      await ensureNoteMetadata(parent, name, sourceFile.lastModified);
      await moveFileEntry(parent, archiveDirectory, sourceHandle, name);
      await removeNoteMetadata(parent, name);
      try {
        await removeUnreferencedImages(parent);
      } catch (error) {
        archiveNotice = translate('noteArchiveImageWarning', { details: error.message });
      }
    } else {
      const sourceHandle = await parent.getDirectoryHandle(name);
      await moveFolderToTrash(parent, archiveDirectory, sourceHandle, name);
    }
    activeNote = null;
    activeNotePath = [];

    if (kind === 'project') {
      forgetLastProject(currentProject);
      try {
        const order = (await readProjectOrder()).filter((projectName) => projectName !== name);
        await saveProjectOrder(order);
      } catch (error) {
        archiveNotice = translate('projectArchiveOrderWarning', { details: error.message });
      }
      for (const expandedPath of expandedPaths) {
        if (expandedPath === pathKey(path) || expandedPath.startsWith(`${pathKey(path)}\u0000`)) expandedPaths.delete(expandedPath);
      }
      currentProject = null;
      currentFolder = null;
      currentFolderParent = null;
      currentFolderPath = [];
      await refreshProjects();
      renderEmptyWorkspace();
    } else if (kind === 'folder') {
      for (const expandedPath of expandedPaths) {
        if (expandedPath === pathKey(path) || expandedPath.startsWith(`${pathKey(path)}\u0000`)) expandedPaths.delete(expandedPath);
      }
      currentFolder = currentProject.handle;
      currentFolderParent = vaultHandle;
      currentFolderPath = [currentProject.name];
      await refreshProjects();
      renderProject(currentProject);
    } else {
      await refreshProjects();
      try {
        await removeNoteMetadata(parent, name);
      } catch (error) {
        showToast(translate('noteMetadataDeleteWarning', { details: error.message }));
      }
      const parentPath = path.slice(0, -1);
      if (parentPath.length > 1) renderFolder(parentPath.at(-1), parentPath);
      else renderProject(currentProject);
    }
    updateControls();
    await updateTrashButton();
    showToast(archiveNotice || translate('archivedItem', { itemType: translateItemType(kind) }));
  } catch (error) {
    showToast(translate('deleteItemError', { itemType: translateItemType(kind), details: error.message }));
  }
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function renderMarkdown(markdown) {
  const lines = markdown.split(/\r?\n/);
  const output = [];
  const splitTableRow = (line) => {
    let row = line.trim();
    if (row.startsWith('|')) row = row.slice(1);
    if (row.endsWith('|')) row = row.slice(0, -1);
    const cells = [];
    let cell = '';
    let escaped = false;
    for (const character of row) {
      if (escaped) {
        cell += character === '|' ? '|' : `\\${character}`;
        escaped = false;
      } else if (character === '\\') escaped = true;
      else if (character === '|') {
        cells.push(cell.trim());
        cell = '';
      } else cell += character;
    }
    if (escaped) cell += '\\';
    cells.push(cell.trim());
    return cells;
  };
  const tableAlignment = (cell) => {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
    if (cell.endsWith(':')) return 'right';
    if (cell.startsWith(':')) return 'left';
    return '';
  };
  const isTableStart = (lineIndex) => {
    if (lineIndex + 1 >= lines.length || !lines[lineIndex].includes('|')) return false;
    const headers = splitTableRow(lines[lineIndex]);
    const separators = splitTableRow(lines[lineIndex + 1]);
    return headers.length > 0 && headers.length === separators.length && separators.every((cell) => tableAlignment(cell) !== null);
  };
  const isBlockStart = (line, lineIndex) => isTableStart(lineIndex) || /^(?:\s*```|#{1,6}\s+|\s*[-*_]{3,}\s*$|\s*[-*+•◦]\s+|\s*\d+[.)]\s+|>\s?)/.test(line);
  const matchListItem = (line) => line.match(/^( *)([-*+•◦]|\d+[.)])\s+(.+)$/);
  const renderList = (startIndex, indent) => {
    const firstItem = matchListItem(lines[startIndex]);
    const ordered = /^\d/.test(firstItem[2]);
    const tag = ordered ? 'ol' : 'ul';
    const items = [];
    let listIndex = startIndex;

    while (listIndex < lines.length) {
      const item = matchListItem(lines[listIndex]);
      if (!item || item[1].length !== indent || /^\d/.test(item[2]) !== ordered) break;
      const sourceIndex = listIndex;
      let itemContent = item[3];
      const task = itemContent.match(/^\[([ xX])\]\s+(.+)$/);
      if (task && !ordered) {
        itemContent = `<label><input type="checkbox" data-task-index="${sourceIndex}" aria-label="${escapeHtml(task[2])}"${task[1].toLowerCase() === 'x' ? ' checked' : ''}><span>${inlineMarkdown(task[2])}</span></label>`;
      } else {
        itemContent = inlineMarkdown(itemContent);
      }
      listIndex++;

      let nestedLists = '';
      while (listIndex < lines.length) {
        const nestedItem = matchListItem(lines[listIndex]);
        if (!nestedItem || nestedItem[1].length <= indent) break;
        const nestedIndent = nestedItem[1].length;
        const nestedList = renderList(listIndex, nestedIndent);
        nestedLists += nestedList.html;
        listIndex = nestedList.nextIndex;
      }

      const taskClass = task && !ordered ? ' class="task-list-item"' : '';
      items.push(`<li${taskClass}>${itemContent}${nestedLists}</li>`);
    }
    return { html: `<${tag}>${items.join('')}</${tag}>`, nextIndex: listIndex };
  };
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }

    if (/^\s*```/.test(line)) {
      const codeLines = [];
      index++;
      while (index < lines.length && !/^\s*```/.test(lines[index])) codeLines.push(lines[index++]);
      if (index < lines.length) index++;
      output.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    if (isTableStart(index)) {
      const headers = splitTableRow(line);
      const alignments = splitTableRow(lines[index + 1]).map(tableAlignment);
      const renderCell = (tag, value, alignment) => {
        const style = alignment ? ` style="text-align:${alignment}"` : '';
        return `<${tag}${style}>${inlineMarkdown(value)}</${tag}>`;
      };
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
        const cells = splitTableRow(lines[index]);
        rows.push(`<tr>${headers.map((_header, column) => renderCell('td', cells[column] ?? '', alignments[column])).join('')}</tr>`);
        index++;
      }
      output.push(`<div class="markdown-table-wrap"><table><thead><tr>${headers.map((header, column) => renderCell('th', header, alignments[column])).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      output.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      index++;
      continue;
    }

    if (/^\s*[-*_]{3,}\s*$/.test(line)) {
      output.push('<hr>');
      index++;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) quoteLines.push(lines[index++].replace(/^>\s?/, ''));
      output.push(`<blockquote>${renderMarkdown(quoteLines.join('\n'))}</blockquote>`);
      continue;
    }

    const firstListItem = matchListItem(line);
    if (firstListItem) {
      const list = renderList(index, firstListItem[1].length);
      output.push(list.html);
      index = list.nextIndex;
      continue;
    }

    const paragraph = [line.trim()];
    index++;
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index], index)) paragraph.push(lines[index++].trim());
    output.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`);
  }
  return output.join('\n') || '<p></p>';
}

function inlineMarkdown(text) {
  let safe = escapeHtml(text);
  const inlineTokens = [];
  const protect = (html) => {
    const marker = `\u0000TOKEN${inlineTokens.length}\u0000`;
    inlineTokens.push(html);
    return marker;
  };
  safe = safe.replace(/`([^`]+)`/g, (_match, code) => {
    return protect(`<code>${code}</code>`);
  });
  safe = safe.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_match, alt, source) => {
    if (/^https?:\/\//i.test(source)) return protect(`<img src="${source}" alt="${alt}">`);
    if (source.startsWith('/') || source.includes('\\') || source.split('/').some((part) => part === '..' || part === '.')) return alt;
    return protect(`<img data-local-path="${source}" alt="${alt}">`);
  });
  const protectedUrls = [];
  safe = safe.replace(/https?:\/\/[^\s<)]+/gi, (url) => {
    const marker = `\u0000URLTOKEN${protectedUrls.length}\u0000`;
    protectedUrls.push(url);
    return marker;
  });
  safe = safe.replace(/~~(.+?)~~/g, '<del>$1</del>');
  safe = safe.replace(/==(.+?)==/g, '<mark>$1</mark>');
  safe = safe.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/__(.+?)__/g, '<strong>$1</strong>');
  safe = safe.replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/_(.+?)_/g, '<em>$1</em>');
  safe = safe.replace(/\u0000URLTOKEN(\d+)\u0000/g, (_match, index) => protectedUrls[Number(index)]);
  safe = safe.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (_match, label, url) => {
    return protect(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  });
  safe = safe.replace(/\[([^\]]+)\]\((__data\/[^)\s]+)\)/g, (_match, label, source) => {
    if (source.split('/').some((part) => part === '.' || part === '..')) return label;
    return protect(`<a class="local-file-link" data-local-path="${source}" download>${label}</a>`);
  });
  safe = safe.replace(/https?:\/\/[^\s<]+/gi, (matchedUrl) => {
    const trailingPunctuation = matchedUrl.match(/[.,!?;:]+$/)?.[0] ?? '';
    const url = trailingPunctuation ? matchedUrl.slice(0, -trailingPunctuation.length) : matchedUrl;
    if (!url) return matchedUrl;
    return `${protect(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)}${trailingPunctuation}`;
  });
  safe = safe.replace(/\u0000TOKEN(\d+)\u0000/g, (_match, index) => inlineTokens[Number(index)]);
  return safe;
}

async function handleImagePaste(event, editor, note) {
  const items = Array.from(event.clipboardData?.items ?? []);
  const images = items
    .filter((item) => item.kind === 'file' && /^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(item.type))
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (images.length === 0) return;

  event.preventDefault();
  if (!note?.directoryHandle) {
    showToast(translate('noteStorageUnavailable'));
    return;
  }

  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  try {
    const markdown = [];
    for (const image of images) {
      const path = await storePastedImage(image, note);
      const alt = sanitizeName((image.name || translate('defaultImageAlt')).replace(/\.[^.]+$/, '')) || translate('defaultImageAlt');
      markdown.push(`![${alt}](${path})`);
    }
    const before = editor.value.slice(0, start);
    const after = editor.value.slice(end);
    const insertion = `${before && !before.endsWith('\n') ? '\n' : ''}${markdown.join('\n')}${after && !after.startsWith('\n') ? '\n' : ''}`;
    editor.setRangeText(insertion, start, end, 'end');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    showToast(translate(images.length === 1 ? 'imageSavedOne' : 'imageSavedMany', { count: images.length, directory: IMAGE_DIRECTORY_NAME }));
  } catch (error) {
    showToast(translate('imageSaveError', { details: error.message }));
  }
}

async function storePastedImage(image, note) {
  const extensionByType = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/avif': 'avif'
  };
  const extension = extensionByType[image.type.toLowerCase()] || 'png';
  const imagesDirectory = await note.directoryHandle.getDirectoryHandle(IMAGE_DIRECTORY_NAME, { create: true });
  let timestamp = Math.floor(Date.now() / 1000);
  let filename = `images-${timestamp}.${extension}`;
  while (await entryExists(imagesDirectory, filename)) filename = `images-${++timestamp}.${extension}`;
  const fileHandle = await imagesDirectory.getFileHandle(filename, { create: true });
  await writeFile(fileHandle, image);
  return `${IMAGE_DIRECTORY_NAME}/${filename}`;
}

async function attachFiles(files, editor, note, selection) {
  if (!note?.directoryHandle) {
    showToast(translate('noteStorageUnavailable'));
    return;
  }
  try {
    const markdown = [];
    for (const file of files) {
      const path = await storeAttachment(file, note);
      markdown.push(`[📎 ${cleanMarkdownLabel(file.name)}](${path})`);
    }
    const before = editor.value.slice(0, selection.start);
    const after = editor.value.slice(selection.end);
    const insertion = `${before && !before.endsWith('\n') ? '\n' : ''}${markdown.join('\n')}${after && !after.startsWith('\n') ? '\n' : ''}`;
    editor.focus();
    editor.setRangeText(insertion, selection.start, selection.end, 'end');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    showToast(translate(files.length === 1 ? 'attachmentSavedOne' : 'attachmentSavedMany', { count: files.length, directory: IMAGE_DIRECTORY_NAME }));
  } catch (error) {
    showToast(translate('attachmentSaveError', { details: error.message }));
  }
}

function cleanMarkdownLabel(value) {
  return value.replace(/[\x00-\x1f\\[\]]/g, '-');
}

function encodeDataFilename(filename) {
  return encodeURIComponent(filename).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function decodeDataFilename(filename) {
  try {
    return decodeURIComponent(filename);
  } catch {
    return filename;
  }
}

async function storeAttachment(file, note) {
  const directory = await note.directoryHandle.getDirectoryHandle(IMAGE_DIRECTORY_NAME, { create: true });
  const originalName = sanitizeName(file.name) || 'attachment';
  const dotIndex = originalName.lastIndexOf('.');
  const base = (dotIndex > 0 ? originalName.slice(0, dotIndex) : originalName) || 'attachment';
  const extension = dotIndex > 0 ? originalName.slice(dotIndex) : '';
  let timestamp = Math.floor(Date.now() / 1000);
  let filename = `${base}-${timestamp}${extension}`;
  while (await entryExists(directory, filename)) filename = `${base}-${++timestamp}${extension}`;
  const handle = await directory.getFileHandle(filename, { create: true });
  await writeFile(handle, file);
  return `${IMAGE_DIRECTORY_NAME}/${encodeDataFilename(filename)}`;
}

async function updateMarkdownPreview(preview, markdown, note) {
  revokePreviewObjectUrls();
  preview.replaceChildren();
  preview.innerHTML = renderMarkdown(markdown);
  await resolveLocalImages(preview, note);
}

async function resolveLocalImages(container, note) {
  const localFiles = Array.from(container.querySelectorAll('[data-local-path]'));
  for (const element of localFiles) {
    try {
      let directory = note.directoryHandle;
      const parts = element.dataset.localPath.split('/').map(decodeDataFilename);
      for (const part of parts.slice(0, -1)) directory = await directory.getDirectoryHandle(part);
      const handle = await directory.getFileHandle(parts.at(-1));
      const objectUrl = URL.createObjectURL(await handle.getFile());
      previewObjectUrls.push(objectUrl);
      if (element instanceof HTMLImageElement) element.src = objectUrl;
      else if (element instanceof HTMLAnchorElement) element.href = objectUrl;
    } catch {
      if (element instanceof HTMLImageElement) element.alt = `${element.alt}${translate('missingImageSuffix')}`;
      else if (element instanceof HTMLAnchorElement) element.textContent += translate('missingImageSuffix');
    }
  }
}

function revokePreviewObjectUrls() {
  for (const objectUrl of previewObjectUrls) URL.revokeObjectURL(objectUrl);
  previewObjectUrls = [];
}
