const ownerTabs = [...document.querySelectorAll('[data-owner-tab]')];
const roomShareLink = document.getElementById('room-share-link');
const copyRoomLinkButton = document.getElementById('copy-room-link');
const shareLinkStatus = document.getElementById('share-link-status');
const shareRoomButton = document.getElementById('share-room-button');
const roomShareStatus = document.getElementById('room-share-status');
const videoLinkInput = document.getElementById('video-url-input');
const setVideoLinkButton = document.getElementById('set-video-link');
const videoLinkStatus = document.getElementById('video-link-status');
const roomVideoUpload = document.getElementById('room-video-upload');
const uploadLabel = document.getElementById('upload-label');
const uploadStatus = document.getElementById('upload-status');
const uploadControl = document.querySelector('.upload-control');

const roomContext = window.streamvorxRoom;
let roomShareToastTimer;
const inviteUrl = new URL('../salas/index.html', window.location.href);
inviteUrl.searchParams.set('code', roomContext.roomId);
roomShareLink.value = inviteUrl.href;

function activateOwnerTab(selectedTab, moveFocus = false) {
    ownerTabs.forEach((tab) => {
        const isSelected = tab === selectedTab;
        tab.classList.toggle('is-active', isSelected);
        tab.setAttribute('aria-selected', String(isSelected));
        tab.tabIndex = isSelected ? 0 : -1;
        document.getElementById(tab.dataset.ownerTab).hidden = !isSelected;
    });
    if (moveFocus) selectedTab.focus();
}

ownerTabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activateOwnerTab(tab));
    tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const direction = event.key === 'ArrowRight' ? 1 : -1;
        activateOwnerTab(ownerTabs[(index + direction + ownerTabs.length) % ownerTabs.length], true);
    });
});

async function copyInvite(statusElement) {
    const showCopyResult = (copied) => {
        statusElement.textContent = copied ? 'Link copiado com sucesso!' : 'Não foi possível copiar o link.';
        if (statusElement === roomShareStatus) {
            clearTimeout(roomShareToastTimer);
            roomShareToastTimer = window.setTimeout(() => {
                roomShareStatus.textContent = '';
            }, 3000);
        }
    };

    try {
        await navigator.clipboard.writeText(roomShareLink.value);
        showCopyResult(true);
    } catch {
        const temporaryInput = document.createElement('textarea');
        temporaryInput.value = roomShareLink.value;
        temporaryInput.setAttribute('readonly', '');
        temporaryInput.style.position = 'fixed';
        temporaryInput.style.opacity = '0';
        document.body.append(temporaryInput);
        temporaryInput.select();
        const copied = document.execCommand('copy');
        temporaryInput.remove();
        showCopyResult(copied);
    }
}

copyRoomLinkButton.addEventListener('click', () => copyInvite(shareLinkStatus));
shareRoomButton.addEventListener('click', () => copyInvite(roomShareStatus));

setVideoLinkButton.addEventListener('click', () => {
    let source = videoLinkInput.value.trim();
    if (!source) {
        videoLinkStatus.textContent = 'Cole o link ou código de incorporação do vídeo.';
        return;
    }
    const iframeTag = source.match(/<iframe\b[^>]*>/i)?.[0];
    const iframeSource = iframeTag?.match(/\bsrc\s*=\s*(["'])(.*?)\1/i)?.[2];
    const pastedEmbedCode = !!iframeSource;
    if (iframeSource) source = iframeSource.replace(/&amp;/g, '&');

    let parsedUrl;
    try { parsedUrl = new URL(source); }
    catch {
        videoLinkStatus.textContent = 'O link não é válido. Para OneDrive, cole o link ou o código de incorporação.';
        return;
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
        videoLinkStatus.textContent = 'O link precisa começar com http:// ou https://.';
        return;
    }

    const host = parsedUrl.hostname.toLowerCase();
    const isOneDriveHost = host === 'onedrive.live.com' || host === '1drv.ms' || host === 'sharepoint.com' || host.endsWith('.sharepoint.com');
    let isOneDrive = isOneDriveHost;
    if (isOneDrive) {
        if (host === 'onedrive.live.com' && !window.streamvorxIsOneDriveEmbed(parsedUrl.href)) {
            const resourceId = parsedUrl.searchParams.get('resid');
            const authKey = parsedUrl.searchParams.get('authkey');
            if (resourceId && authKey) parsedUrl.pathname = '/embed';
        }
        if (!window.streamvorxIsOneDriveEmbed(parsedUrl.href)) {
            videoLinkStatus.textContent = pastedEmbedCode
                ? 'Esse código não parece ser um player de vídeo do OneDrive. Copie o código em Compartilhar → Inserir/Embed.'
                : 'Use o código de incorporação do OneDrive (Compartilhar → Inserir/Embed), não o link curto 1drv.ms.';
            return;
        }
    }

    setVideoLinkButton.disabled = true;
    roomContext.socket.timeout(7000).emit('video:change', { videoUrl: parsedUrl.href }, (timeoutError, response) => {
        setVideoLinkButton.disabled = false;
        videoLinkStatus.textContent = timeoutError
            ? 'O servidor não respondeu.'
            : response?.erro || (isOneDrive
                ? 'Player do OneDrive enviado para a sala. Cada pessoa precisa ter permissão para assistir ao arquivo.'
                : 'Vídeo atualizado para a sala.');
        if (!timeoutError && response?.ok) videoLinkInput.value = '';
    });
});

const roomVideoList = document.getElementById('room-video-list');
const roomVideoEmpty = document.getElementById('room-video-empty');
const roomVideoCount = document.getElementById('room-video-count');
const uploadStorageKey = `streamvorx:upload:${roomContext.roomId}`;
const uploadChunkSize = 4 * 1024 * 1024;
let roomUploads = { files: [], active: null };
let localUpload = null;
let uploadRunning = false;
let uploadSpeedSample = null;

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
    return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

function estimateRemaining(received, total, startedAt) {
    const elapsedSeconds = (Date.now() - startedAt) / 1000;
    const bytesPerSecond = elapsedSeconds > 0 ? received / elapsedSeconds : 0;
    if (!bytesPerSecond || received >= total) return 'calculando tempo restante…';
    const remainingSeconds = Math.ceil((total - received) / bytesPerSecond);
    if (remainingSeconds < 60) return `cerca de ${remainingSeconds}s restantes`;
    const minutes = Math.floor(remainingSeconds / 60);
    const seconds = remainingSeconds % 60;
    return `cerca de ${minutes}min ${seconds}s restantes`;
}

function estimateRemainingAtSpeed(received, total, bytesPerSecond) {
    if (!bytesPerSecond || received >= total) return 'calculando tempo restante…';
    const seconds = Math.ceil((total - received) / bytesPerSecond);
    if (seconds < 60) return `cerca de ${seconds}s restantes`;
    return `cerca de ${Math.floor(seconds / 60)}min ${seconds % 60}s restantes`;
}

function toast(message) {
    roomShareStatus.textContent = message;
    clearTimeout(roomShareToastTimer);
    roomShareToastTimer = window.setTimeout(() => { roomShareStatus.textContent = ''; }, 4000);
}

window.addEventListener('streamvorx:room-toast', (event) => toast(event.detail?.message || 'Vídeo pronto para assistir.'));

function setUploadState(snapshot) {
    const previous = roomUploads.active;
    const current = snapshot?.active;
    if (current && previous?.uploadId === current.uploadId && current.received > previous.received) {
        const now = Date.now();
        const elapsed = (now - (uploadSpeedSample?.at || now)) / 1000;
        const delta = current.received - (uploadSpeedSample?.received ?? previous.received);
        if (elapsed > 0 && delta > 0) uploadSpeedSample = { uploadId: current.uploadId, received: current.received, at: now, bytesPerSecond: delta / elapsed };
    } else if (current) {
        uploadSpeedSample = { uploadId: current.uploadId, received: current.received, at: Date.now(), bytesPerSecond: 0 };
    } else {
        uploadSpeedSample = null;
    }
    roomUploads = snapshot || { files: [], active: null };
    renderRoomUploads();
}

window.addEventListener('streamvorx:uploads', (event) => setUploadState(event.detail));
window.addEventListener('streamvorx:room-role-updated', renderRoomUploads);

function makeVideoInfo(name, metadata) {
    const info = document.createElement('div');
    info.className = 'room-video-info';
    const title = document.createElement('span');
    title.className = 'room-video-name';
    title.textContent = name;
    title.title = name;
    const meta = document.createElement('span');
    meta.className = 'room-video-meta';
    meta.textContent = metadata;
    info.append(title, meta);
    return info;
}

function renderRoomUploads() {
    const files = roomUploads.files || [];
    const active = roomUploads.active;
    roomVideoCount.textContent = String(files.length + (active ? 1 : 0));
    roomVideoList.replaceChildren();
    roomVideoEmpty.hidden = files.length > 0 || !!active;

    if (active) {
        const ownUpload = active.uploaderId === roomContext.userId;
        const isLocalActive = localUpload?.uploadId === active.uploadId;
        const received = isLocalActive ? localUpload.received : active.received;
        const percent = active.fileSize ? Math.min(100, (received / active.fileSize) * 100) : 0;
        const item = document.createElement('li');
        item.className = 'room-video-item is-uploading';
        item.append(makeVideoInfo(active.fileName, `Enviado por ${active.uploaderName} · ${formatBytes(received)} de ${formatBytes(active.fileSize)}`));
        const progress = document.createElement('progress');
        progress.className = 'room-video-progress';
        progress.max = active.fileSize || 1;
        progress.value = Math.min(received, active.fileSize || 0);
        progress.setAttribute('aria-label', `Upload ${Math.floor(percent)}% concluído`);
        item.append(progress);
        const status = document.createElement('span');
        status.className = 'room-video-meta';
        status.textContent = isLocalActive && uploadRunning
            ? `${Math.floor(percent)}% · ${estimateRemaining(received, active.fileSize, localUpload.startedAt)}`
            : ownUpload
                ? `${Math.floor(percent)}% · Envio pausado; selecione o mesmo arquivo para continuar.`
                : `${Math.floor(percent)}% · ${estimateRemainingAtSpeed(received, active.fileSize, uploadSpeedSample?.uploadId === active.uploadId ? uploadSpeedSample.bytesPerSecond : 0)}`;
        item.append(status);

        if (ownUpload && !uploadRunning) {
            const resume = document.createElement('button');
            resume.type = 'button';
            resume.className = 'room-video-action';
            resume.textContent = 'Continuar';
            resume.addEventListener('click', () => {
                roomVideoUpload.value = '';
                roomVideoUpload.click();
            });
            item.append(resume);
        }
        if ((ownUpload && !uploadRunning) || roomContext.getRole() === 'owner') {
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'room-video-action';
            cancel.textContent = 'Cancelar';
            cancel.addEventListener('click', async () => {
                cancel.disabled = true;
                try {
                    await requestUploadJson(`/api/rooms/${encodeURIComponent(roomContext.roomId)}/video-uploads/${encodeURIComponent(active.uploadId)}/cancel`, { method: 'POST' });
                    if (localUpload?.uploadId === active.uploadId) {
                        localStorage.removeItem(uploadStorageKey);
                        localUpload = null;
                    }
                    uploadStatus.textContent = 'Upload cancelado.';
                } catch (error) {
                    toast(error.message);
                    cancel.disabled = false;
                }
            });
            item.append(cancel);
        }
        roomVideoList.append(item);
    }

    files.slice().reverse().forEach((file) => {
        const item = document.createElement('li');
        item.className = 'room-video-item';
        item.append(makeVideoInfo(file.fileName, `Enviado por ${file.uploaderName} · ${formatBytes(file.fileSize)} · Pronto para assistir`));
        if (['owner', 'moderator'].includes(roomContext.getRole())) {
            const play = document.createElement('button');
            play.type = 'button';
            play.className = 'room-video-action';
            play.textContent = '▶ Assistir';
            play.setAttribute('aria-label', `Reproduzir ${file.fileName} para a sala`);
            play.addEventListener('click', () => {
                play.disabled = true;
                const videoUrl = new URL(file.videoUrl, roomContext.serverUrl).href;
                roomContext.socket.timeout(7000).emit('video:change', { videoUrl, autoplay: true }, (timeoutError, response) => {
                    play.disabled = false;
                    if (timeoutError || !response?.ok) toast(response?.erro || 'Não foi possível iniciar o vídeo.');
                    else toast(`${file.fileName} começou a ser reproduzido para a sala.`);
                });
            });
            item.append(play);

            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'room-video-action room-video-delete';
            remove.textContent = 'Apagar';
            remove.setAttribute('aria-label', `Apagar ${file.fileName} da sala`);
            remove.addEventListener('click', async () => {
                if (!window.confirm(`Apagar “${file.fileName}” da sala? Se estiver no player, a reprodução será encerrada para todos.`)) return;
                remove.disabled = true;
                try {
                    await requestUploadJson(`/api/rooms/${encodeURIComponent(roomContext.roomId)}/video-uploads/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
                    uploadStatus.textContent = 'Vídeo apagado. Você já pode enviar outro arquivo.';
                } catch (error) {
                    toast(error.message);
                    remove.disabled = false;
                }
            });
            item.append(remove);
        }
        roomVideoList.append(item);
    });

    const hasActiveUpload = !!active;
    const canUpload = ['owner', 'moderator'].includes(roomContext.getRole());
    const ownActiveUpload = active?.uploaderId === roomContext.userId;
    const hasTwoFiles = files.length >= 2;
    roomVideoUpload.disabled = !canUpload || hasTwoFiles || (hasActiveUpload && (!ownActiveUpload || uploadRunning));
    uploadControl.setAttribute('aria-disabled', String(roomVideoUpload.disabled));
    if (!canUpload) uploadLabel.textContent = 'Somente dono e moderadores enviam';
    else if (hasTwoFiles) uploadLabel.textContent = 'Apague um vídeo para enviar outro';
    else if (active) uploadLabel.textContent = ownActiveUpload ? 'Envio pausado' : 'Aguarde o upload atual';
    else uploadLabel.textContent = 'Escolher vídeo';
    if (hasTwoFiles) uploadStatus.textContent = 'Limite de 2 vídeos atingido. Apague um anterior para liberar espaço.';
    else if (uploadStatus.textContent.startsWith('Limite de 2 vídeos atingido.')) uploadStatus.textContent = 'Até 2 vídeos por sala, com no máximo 2 GB somados.';
}

function uploadApi(path) {
    return new URL(path, roomContext.serverUrl).href;
}

async function requestUploadJson(path, options = {}) {
    const response = await fetch(uploadApi(path), {
        ...options,
        headers: { 'X-Room-Token': roomContext.getToken(), ...(options.headers || {}) },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) {
        const fallback = response.status === 404 && options.method === 'DELETE'
            ? 'A rota de exclusão não está disponível. Reinicie o backend local e tente de novo.'
            : `Não foi possível concluir a solicitação (HTTP ${response.status}).`;
        throw new Error(result.erro || fallback);
    }
    return result;
}

function sendChunk(path, chunk, range, onProgress) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', uploadApi(path));
        xhr.setRequestHeader('X-Room-Token', roomContext.getToken());
        xhr.setRequestHeader('Content-Range', range);
        xhr.upload.addEventListener('progress', (event) => { if (event.lengthComputable) onProgress(event.loaded); });
        xhr.addEventListener('load', () => {
            let result = {};
            try { result = JSON.parse(xhr.responseText); } catch { /* resposta inválida */ }
            if (xhr.status >= 200 && xhr.status < 300 && result.ok) resolve(result);
            else reject(new Error(result.erro || 'O trecho do upload falhou.'));
        });
        xhr.addEventListener('error', () => reject(new Error('Conexão interrompida durante o upload.')));
        xhr.addEventListener('abort', () => reject(new Error('O upload foi interrompido.')));
        xhr.send(chunk);
    });
}

async function uploadVideo(file) {
    if (!['owner', 'moderator'].includes(roomContext.getRole())) return;
    const extension = file.name.split('.').pop().toLowerCase();
    const mimeByExtension = { mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg', ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska' };
    const mimeType = mimeByExtension[extension];
    if (!mimeType) {
        uploadStatus.textContent = 'Formato não suportado. Use MP4, WebM, OGG, MOV ou MKV.';
        return;
    }
    if (!file.size || file.size > 2 * 1024 * 1024 * 1024) {
        uploadStatus.textContent = 'O arquivo precisa ter até 2 GB.';
        return;
    }
    if (roomUploads.active && roomUploads.active.uploaderId !== roomContext.userId) {
        uploadStatus.textContent = `${roomUploads.active.uploaderName} está enviando um vídeo. Aguarde terminar.`;
        return;
    }

    const fileIdentity = { fileName: file.name, fileSize: file.size, lastModified: file.lastModified, mimeType };
    let saved;
    try { saved = JSON.parse(localStorage.getItem(uploadStorageKey) || 'null'); } catch { saved = null; }
    const matchesSaved = saved && Object.keys(fileIdentity).every((key) => saved[key] === fileIdentity[key]);
    if (roomUploads.active?.uploaderId === roomContext.userId && (!matchesSaved || saved.uploadId !== roomUploads.active.uploadId)) {
        uploadStatus.textContent = 'Já existe um envio pausado. Selecione o mesmo arquivo para continuar ou cancele o envio atual.';
        return;
    }
    const uploadId = matchesSaved ? saved.uploadId : crypto.randomUUID();
    const savedMetadata = { ...fileIdentity, uploadId };
    localStorage.setItem(uploadStorageKey, JSON.stringify(savedMetadata));

    uploadRunning = true;
    localUpload = { uploadId, received: 0, startedAt: Date.now() };
    uploadControl.setAttribute('aria-busy', 'true');
    uploadStatus.textContent = 'Preparando envio retomável…';
    try {
        const roomPath = `/api/rooms/${encodeURIComponent(roomContext.roomId)}/video-uploads`;
        const start = await requestUploadJson(`${roomPath}/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ uploadId, fileName: file.name, fileSize: file.size, mimeType }),
        });
        localUpload.received = start.received;
        roomUploads.active = {
            uploadId, fileName: file.name, fileSize: file.size, received: start.received,
            uploaderId: roomContext.userId, uploaderName: roomContext.name, status: 'uploading',
        };
        renderRoomUploads();

        let offset = start.received;
        while (offset < file.size) {
            const chunkStart = offset;
            const end = Math.min(offset + uploadChunkSize, file.size);
            const chunk = file.slice(offset, end);
            let chunkResult;
            let lastError;
            for (let attempt = 0; attempt < 4; attempt += 1) {
                try {
                    chunkResult = await sendChunk(
                        `${roomPath}/${encodeURIComponent(uploadId)}/chunk`, chunk,
                        `bytes ${offset}-${end - 1}/${file.size}`,
                        (loaded) => {
                            localUpload.received = offset + loaded;
                            if (roomUploads.active?.uploadId === uploadId) roomUploads.active.received = localUpload.received;
                            renderRoomUploads();
                        },
                    );
                    break;
                } catch (error) {
                    lastError = error;
                    uploadStatus.textContent = `Reconectando ao upload… (${attempt + 1}/4)`;
                    await new Promise((resolve) => window.setTimeout(resolve, 900 * (attempt + 1)));
                    try {
                        const status = await requestUploadJson(`${roomPath}/${encodeURIComponent(uploadId)}/status`);
                        offset = status.received;
                        localUpload.received = offset;
                        if (offset > chunkStart || offset >= end) {
                            chunkResult = { ok: true, received: offset, ready: offset === file.size };
                            break;
                        }
                    } catch (statusError) {
                        lastError = statusError;
                    }
                }
            }
            if (!chunkResult) throw lastError || new Error('O envio foi pausado. Selecione o mesmo arquivo para continuar.');
            offset = chunkResult.received;
            localUpload.received = offset;
            if (chunkResult.ready) break;
            roomUploads.active.received = offset;
            renderRoomUploads();
        }
        localStorage.removeItem(uploadStorageKey);
        localUpload = null;
        uploadStatus.textContent = 'Upload pronto. Todos na sala já podem assistir.';
        toast(`${file.name} está pronto para todos assistirem.`);
    } catch (error) {
        uploadStatus.textContent = `${error.message} Se falhar, selecione o mesmo arquivo para continuar do ponto salvo.`;
    } finally {
        uploadRunning = false;
        uploadControl.removeAttribute('aria-busy');
        renderRoomUploads();
    }
}

roomVideoUpload.addEventListener('change', () => {
    const selectedFile = roomVideoUpload.files[0];
    if (!selectedFile) return;
    uploadLabel.textContent = selectedFile.name;
    uploadVideo(selectedFile);
});

uploadControl.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (roomVideoUpload.disabled) return;
    event.preventDefault();
    roomVideoUpload.click();
});

renderRoomUploads();
