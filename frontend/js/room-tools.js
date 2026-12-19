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
    const videoUrl = videoLinkInput.value.trim();
    if (!videoUrl) {
        videoLinkStatus.textContent = 'Cole o link direto do vídeo.';
        return;
    }
    setVideoLinkButton.disabled = true;
    roomContext.socket.timeout(7000).emit('video:change', { videoUrl }, (timeoutError, response) => {
        setVideoLinkButton.disabled = false;
        videoLinkStatus.textContent = timeoutError ? 'O servidor não respondeu.' : response?.erro || 'Vídeo atualizado para a sala.';
        if (!timeoutError && response?.ok) videoLinkInput.value = '';
    });
});

async function uploadVideo(file) {
    const extension = file.name.split('.').pop().toLowerCase();
    const mimeByExtension = { mp4: 'video/mp4', webm: 'video/webm', ogg: 'video/ogg', ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska' };
    const mimeType = mimeByExtension[extension];
    if (!mimeType) {
        uploadStatus.textContent = 'Formato não suportado. Use MP4, WebM, OGG, MOV ou MKV.';
        return;
    }
    if (file.size > 500 * 1024 * 1024) {
        uploadStatus.textContent = 'O arquivo excede o limite de 500 MB.';
        return;
    }

    uploadStatus.textContent = 'Enviando vídeo…';
    uploadControl.setAttribute('aria-busy', 'true');
    try {
        const response = await fetch(`/api/rooms/${encodeURIComponent(roomContext.roomId)}/video-upload`, {
            method: 'POST',
            headers: {
                'Content-Type': mimeType,
                'X-Room-Token': roomContext.getToken(),
            },
            body: file,
        });
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.erro || 'O upload falhou.');
        uploadStatus.textContent = 'Vídeo enviado e compartilhado com a sala.';
    } catch (error) {
        uploadStatus.textContent = error.message || 'O upload não foi concluído.';
    } finally {
        uploadControl.removeAttribute('aria-busy');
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
    event.preventDefault();
    roomVideoUpload.click();
});
