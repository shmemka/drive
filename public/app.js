const fileInput = document.getElementById('file-input');
const dropzone = document.getElementById('dropzone');
const desktopUploadBtn = document.getElementById('desktop-upload-btn');
const mobileUploadBtn = document.getElementById('mobile-upload-btn');
const uploadQueue = document.getElementById('upload-queue');
const searchWrap = document.getElementById('search-wrap');
const searchInput = document.getElementById('search-input');
const fileList = document.getElementById('file-list');
const fileCount = document.getElementById('file-count');
const emptyState = document.getElementById('empty-state');
const noResults = document.getElementById('no-results');
const deleteDialog = document.getElementById('delete-dialog');
const deleteDialogName = document.getElementById('delete-dialog-name');
const toastRegion = document.getElementById('toast-region');
const srStatus = document.getElementById('sr-status');

let allFiles = [];
let pendingDeleteId = null;

// Safari fallback for <dialog closedby="any">
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  deleteDialog.addEventListener('pointerdown', (e) => {
    pressedOutside = outside(e, deleteDialog);
  });
  deleteDialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && outside(e, deleteDialog)) {
      deleteDialog.returnValue = '';
      deleteDialog.close();
    }
  });
}

function pluralFiles(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} файл`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} файла`;
  return `${n} файлов`;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

function formatDate(iso) {
  const date = new Date(iso);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `Сегодня, ${time}`;
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) + `, ${time}`;
}

function fileIconSvg(mimeType = '') {
  if (mimeType.startsWith('image/')) {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5" stroke="currentColor" stroke-width="1.6"/><circle cx="8.5" cy="9.5" r="1.5" fill="currentColor"/><path d="M21 16L16 11L7 20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  if (mimeType.startsWith('video/')) {
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" stroke-width="1.6"/><path d="M10 9.5L15 12L10 14.5V9.5Z" fill="currentColor"/></svg>`;
  }
  return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14 3H7C5.89543 3 5 3.89543 5 5V19C5 20.1046 5.89543 21 7 21H17C18.1046 21 19 20.1046 19 19V8L14 3Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M14 3V8H19" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
}

function showToast(message) {
  srStatus.textContent = message;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('popover', 'manual');

  const text = document.createElement('span');
  text.textContent = message;

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', 'Закрыть уведомление');
  closeBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M18 6L6 18M6 6L18 18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;

  toast.append(text, closeBtn);
  toastRegion.appendChild(toast);

  if (typeof toast.showPopover === 'function') {
    toast.showPopover();
  }

  let timer = null;
  const dismiss = () => {
    clearTimeout(timer);
    if (typeof toast.hidePopover === 'function' && toast.matches(':popover-open')) {
      toast.hidePopover();
    }
    toast.remove();
  };

  closeBtn.addEventListener('click', dismiss);
  timer = setTimeout(() => {
    if (!toast.contains(document.activeElement)) dismiss();
  }, 3200);
}

function renderFiles() {
  const query = searchInput.value.trim().toLowerCase();
  const filtered = query
    ? allFiles.filter((f) => f.name.toLowerCase().includes(query))
    : allFiles;

  fileCount.textContent = pluralFiles(allFiles.length);
  searchWrap.hidden = allFiles.length === 0;
  emptyState.hidden = allFiles.length > 0;
  noResults.hidden = allFiles.length === 0 || filtered.length > 0;

  fileList.innerHTML = '';
  for (const file of filtered) {
    const li = document.createElement('li');
    li.className = 'file-row';

    const icon = document.createElement('div');
    icon.className = 'file-icon';
    icon.innerHTML = fileIconSvg(file.mimeType);

    const info = document.createElement('div');
    info.className = 'file-info';

    const link = document.createElement('a');
    link.className = 'file-name';
    link.href = `/api/files/${encodeURIComponent(file.id)}/download`;
    link.download = file.name;
    link.textContent = file.name;

    const meta = document.createElement('span');
    meta.className = 'file-meta';
    meta.textContent = `${formatSize(file.size)} · ${formatDate(file.createdAt)}`;

    info.append(link, meta);

    const actions = document.createElement('div');
    actions.className = 'file-actions';

    const dlBtn = document.createElement('a');
    dlBtn.className = 'icon-btn';
    dlBtn.href = `/api/files/${encodeURIComponent(file.id)}/download`;
    dlBtn.download = file.name;
    dlBtn.setAttribute('aria-label', `Скачать ${file.name}`);
    dlBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 4V16M12 16L7.5 11.5M12 16L16.5 11.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 17V18.5C4 19.6046 4.89543 20.5 6 20.5H18C19.1046 20.5 20 19.6046 20 18.5V17" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-btn is-delete';
    delBtn.setAttribute('aria-label', `Удалить ${file.name}`);
    delBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M18 6L6 18M6 6L18 18" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;
    delBtn.addEventListener('click', () => {
      pendingDeleteId = file.id;
      deleteDialogName.textContent = file.name;
      deleteDialog.showModal();
    });

    actions.append(dlBtn, delBtn);
    li.append(icon, info, actions);
    fileList.appendChild(li);
  }
}

async function fetchFiles() {
  try {
    const res = await fetch('/api/files', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    allFiles = Array.isArray(data.files) ? data.files : [];
    renderFiles();
  } catch {
    // ignore transient polling errors
  }
}

function uploadSingleFile(file) {
  return new Promise((resolve) => {
    uploadQueue.hidden = false;

    const item = document.createElement('div');
    item.className = 'upload-item';

    const head = document.createElement('div');
    head.className = 'upload-item-head';

    const name = document.createElement('span');
    name.className = 'upload-item-name';
    name.textContent = file.name;

    const pct = document.createElement('span');
    pct.className = 'upload-item-pct';
    pct.textContent = '0%';

    const bar = document.createElement('progress');
    bar.max = 100;
    bar.value = 0;
    bar.setAttribute('aria-label', `Загрузка ${file.name}`);

    head.append(name, pct);
    item.append(head, bar);
    uploadQueue.appendChild(item);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/files');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) {
        const percent = Math.round((e.loaded / e.total) * 100);
        bar.value = percent;
        pct.textContent = `${percent}%`;
      }
    });

    xhr.addEventListener('load', () => {
      item.remove();
      if (uploadQueue.children.length === 0) uploadQueue.hidden = true;
      if (xhr.status >= 200 && xhr.status < 300) {
        showToast(`Загружен: ${file.name}`);
      } else {
        showToast(`Ошибка загрузки: ${file.name}`);
      }
      resolve();
    });

    xhr.addEventListener('error', () => {
      item.remove();
      if (uploadQueue.children.length === 0) uploadQueue.hidden = true;
      showToast(`Сбой сети при загрузке ${file.name}`);
      resolve();
    });

    xhr.send(file);
  });
}

async function handleFiles(files) {
  if (!files || files.length === 0) return;
  for (const file of Array.from(files)) {
    await uploadSingleFile(file);
  }
  await fetchFiles();
}

desktopUploadBtn.addEventListener('click', () => fileInput.click());
mobileUploadBtn.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', () => {
  handleFiles(fileInput.files);
  fileInput.value = '';
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('is-dragover');
});

dropzone.addEventListener('dragleave', () => {
  dropzone.classList.remove('is-dragover');
});

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('is-dragover');
  handleFiles(e.dataTransfer?.files);
});

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  if (e.target !== dropzone && !dropzone.contains(e.target)) {
    e.preventDefault();
    handleFiles(e.dataTransfer?.files);
  }
});

searchInput.addEventListener('input', renderFiles);

deleteDialog.addEventListener('close', async () => {
  const action = deleteDialog.returnValue;
  deleteDialog.returnValue = '';
  if (action === 'confirm' && pendingDeleteId) {
    const id = pendingDeleteId;
    pendingDeleteId = null;
    try {
      const res = await fetch(`/api/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        allFiles = allFiles.filter((f) => f.id !== id);
        renderFiles();
        showToast('Файл удалён');
      } else {
        showToast('Не удалось удалить файл');
      }
    } catch {
      showToast('Ошибка сети при удалении');
    }
  } else {
    pendingDeleteId = null;
  }
});

fetchFiles();
setInterval(() => {
  if (document.visibilityState === 'visible') fetchFiles();
}, 5000);
window.addEventListener('focus', fetchFiles);
