const roomParams = new URLSearchParams(window.location.search);
const roomId = (roomParams.get('roomId') || roomParams.get('code') || '').trim().toLowerCase();
const userName = (roomParams.get('name') || roomParams.get('username') || '').trim();
const roomTokenKey = `streamvorx:room:${roomId}`;
const savedRoomToken = localStorage.getItem(roomTokenKey);
const roomSocket = io(window.STREAMVORX_SERVER_URL);
const chatLog = document.getElementById('chat');
const chatInput = document.getElementById('chat-input');
const chatSendButton = document.getElementById('chat-send');
const player = document.getElementById('player-video');
const playerShell = document.getElementById('player-shell');
const oneDrivePlayer = document.getElementById('onedrive-player');
const roomStatus = document.getElementById('room-status');
const ownerTools = document.getElementById('owner-tools');
const playbackControlSetting = document.getElementById('playback-control-setting');
const everyoneCanControlInput = document.getElementById('everyone-can-control');
const roleStatus = document.getElementById('role-change-status');
const allUserLists = {
    owner: document.getElementById('owner-list'),
    moderator: document.getElementById('moderator-list'),
    participant: document.getElementById('participant-list'),
};

let currentUserId = null;
let currentRole = null;
let applyingRemoteState = false;
let lastVideoUrl = '';

window.streamvorxRoom = {
    socket: roomSocket,
    serverUrl: window.STREAMVORX_SERVER_URL,
    roomId,
    getToken: () => localStorage.getItem(roomTokenKey),
    getRole: () => currentRole,
    userId: null,
    videoUrl: null,
    settings: {},
    canControl: false,
    name: userName,
};

function isOneDriveEmbed(value) {
    try {
        const url = new URL(value);
        const host = url.hostname.toLowerCase();
        const trustedHost = host === 'onedrive.live.com' || host.endsWith('.sharepoint.com');
        const embedPath = /\/embed(?:\.aspx)?\/?$/i.test(url.pathname)
            || /\/_layouts\/15\/embed\.aspx$/i.test(url.pathname)
            || url.searchParams.get('action') === 'embedview';
        return url.protocol === 'https:' && trustedHost && embedPath;
    } catch {
        return false;
    }
}

window.streamvorxIsOneDriveEmbed = isOneDriveEmbed;

function updatePlayerPermission() {
    const canControl = currentRole === 'owner' || currentRole === 'moderator' || !!window.streamvorxRoom.settings?.everyoneCanControl;
    window.streamvorxRoom.canControl = canControl;
    player.controls = false;
    window.dispatchEvent(new Event('streamvorx:player-permissions'));
    window.dispatchEvent(new Event('streamvorx:room-role-updated'));
}

function showRoomStatus(message) {
    roomStatus.textContent = message;
    roomStatus.hidden = !message;
}

function leaveToRooms(message) {
    showRoomStatus(message);
    sessionStorage.setItem('streamvorx:room-error', message);
    roomSocket.disconnect();
    window.setTimeout(() => window.location.assign('../salas/index.html'), 1800);
}

function roleLabel(role) {
    return role === 'owner' ? 'Dono' : role === 'moderator' ? 'Moderador' : 'Participante';
}

function createUserAction(user) {
    if (currentRole !== 'owner' || user.id === currentUserId) return null;
    if (user.role === 'owner') return null;

    const button = document.createElement('button');
    const promoting = user.role === 'participant';
    button.type = 'button';
    button.className = promoting ? 'promote-user' : 'demote-user';
    button.textContent = promoting ? '↑' : '↓';
    button.title = promoting ? 'Promover a moderador' : 'Rebaixar para participante';
    button.setAttribute('aria-label', `${promoting ? 'Promover' : 'Rebaixar'} ${user.name} ${promoting ? 'a moderador' : 'para participante'}`);
    button.addEventListener('click', () => {
        const nextRole = promoting ? 'moderator' : 'participant';
        button.disabled = true;
        roomSocket.timeout(6000).emit('room:role:set', { userId: user.id, role: nextRole }, (timeoutError, response) => {
            button.disabled = false;
            if (timeoutError || !response?.ok) {
                roleStatus.textContent = response?.erro || 'Não foi possível alterar o cargo.';
            } else {
                roleStatus.textContent = `${user.name} agora é ${roleLabel(nextRole).toLowerCase()}.`;
            }
        });
    });
    return button;
}

function renderUsers(users) {
    const self = users.find((user) => user.id === currentUserId);
    if (self) {
        currentRole = self.role;
        window.streamvorxRoom.role = currentRole;
        ownerTools.hidden = !['owner', 'moderator'].includes(currentRole);
        playbackControlSetting.hidden = currentRole !== 'owner';
        updatePlayerPermission();
    }

    Object.values(allUserLists).forEach((list) => { list.replaceChildren(); });
    users.forEach((user) => {
        const item = document.createElement('li');
        item.className = 'user-item';
        item.dataset.userId = user.id;

        const avatar = document.createElement('span');
        avatar.className = `user-avatar${user.role === 'owner' ? ' avatar-owner' : user.role === 'moderator' ? ' avatar-moderator' : ''}`;
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = Array.from(user.name)[0]?.toUpperCase() || '?';

        const name = document.createElement('span');
        name.className = 'user-name';
        name.textContent = user.name;

        item.append(avatar, name);
        if (user.role !== 'participant') {
            const badge = document.createElement('span');
            badge.className = `user-role user-role--${user.role}`;
            badge.textContent = user.role === 'owner' ? 'Dono' : 'Mod';
            item.append(badge);
        }

        const action = createUserAction(user);
        if (action) item.append(action);
        allUserLists[user.role]?.append(item);
    });

    const count = users.length;
    const countElement = document.getElementById('participant-count');
    countElement.textContent = String(count);
    countElement.setAttribute('aria-label', `${count} ${count === 1 ? 'participante' : 'participantes'}`);
}

function syncVideo(state) {
    if (!state) return;
    window.streamvorxRoom.videoUrl = state.videoUrl || null;
    window.dispatchEvent(new Event('streamvorx:media-source'));
    if (!state.videoUrl) {
        if (lastVideoUrl) {
            lastVideoUrl = '';
            player.pause();
            player.removeAttribute('src');
            player.load();
            playerShell.classList.remove('youtube-active');
            playerShell.classList.remove('onedrive-active');
            oneDrivePlayer.replaceChildren();
            window.streamvorxYouTube?.clear();
        }
        return;
    }
    const youtubeId = extractYoutubeVideoId(state.videoUrl);
    const oneDriveEmbed = isOneDriveEmbed(state.videoUrl);
    if (state.videoUrl !== lastVideoUrl) {
        lastVideoUrl = state.videoUrl;
        if (youtubeId) {
            playerShell.classList.remove('onedrive-active');
            oneDrivePlayer.replaceChildren();
            playerShell.classList.add('youtube-active');
            applyingRemoteState = true;
            player.pause();
            window.setTimeout(() => { applyingRemoteState = false; }, 700);
            window.streamvorxYouTube?.load(youtubeId);
        } else if (oneDriveEmbed) {
            playerShell.classList.remove('youtube-active');
            playerShell.classList.add('onedrive-active');
            window.streamvorxYouTube?.clear();
            applyingRemoteState = true;
            player.pause();
            player.removeAttribute('src');
            player.load();
            window.setTimeout(() => { applyingRemoteState = false; }, 700);
            const iframe = document.createElement('iframe');
            iframe.src = state.videoUrl;
            iframe.title = 'Vídeo compartilhado pelo OneDrive';
            iframe.allow = 'autoplay; fullscreen; picture-in-picture';
            iframe.allowFullscreen = true;
            iframe.referrerPolicy = 'strict-origin-when-cross-origin';
            oneDrivePlayer.replaceChildren(iframe);
        } else {
            playerShell.classList.remove('youtube-active');
            playerShell.classList.remove('onedrive-active');
            oneDrivePlayer.replaceChildren();
            window.streamvorxYouTube?.clear();
            player.src = state.videoUrl;
            player.load();
        }
        window.dispatchEvent(new Event('streamvorx:media-source'));
    }

    if (!Number.isFinite(state.time)) return;
    if (youtubeId) {
        window.streamvorxYouTube?.sync({ time: state.time, playing: state.playing });
    } else {
        applyingRemoteState = true;
        if (Math.abs(player.currentTime - state.time) > 1.25) player.currentTime = state.time;
        if (state.playing) player.play().catch((error) => {
            if (error?.name === 'NotAllowedError') {
                showRoomStatus('O navegador bloqueou o início automático. Toque em reproduzir para sincronizar o vídeo.');
            } else if (error?.name !== 'AbortError') {
                showRoomStatus('Não foi possível reproduzir este arquivo. Verifique se o formato de vídeo é compatível com o navegador.');
            }
        });
        else player.pause();
        window.setTimeout(() => { applyingRemoteState = false; }, 500);
    }
}

function extractYoutubeVideoId(value) {
    try {
        const url = new URL(value);
        const host = url.hostname.replace(/^www\./, '').toLowerCase();
        let id = '';
        if (host === 'youtu.be') id = url.pathname.split('/').filter(Boolean)[0] || '';
        else if (['youtube.com', 'm.youtube.com', 'youtube-nocookie.com'].includes(host)) {
            id = url.searchParams.get('v') || url.pathname.match(/^\/(?:embed|shorts|live)\/([^/?]+)/)?.[1] || '';
        }
        return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    } catch {
        return null;
    }
}

function submitChat() {
    const text = chatInput.value.trim();
    if (!text || !roomSocket.connected) return;
    roomSocket.emit('chat:send', { text });
    chatInput.value = '';
}

chatInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submitChat();
});
chatSendButton.addEventListener('click', submitChat);

roomSocket.on('connect', () => {
    if (!roomId || !userName) {
        leaveToRooms('Informe seu nome e um código de sala. Voltando para a página de salas…');
        return;
    }

    roomSocket.timeout(8000).emit('room:join', {
        roomId,
        name: userName,
        token: savedRoomToken,
    }, (timeoutError, response) => {
        if (timeoutError || !response?.ok) {
            leaveToRooms(response?.erro || 'Não foi possível entrar na sala. Verifique o código.');
            return;
        }

        currentUserId = response.userId;
        window.streamvorxRoom.userId = currentUserId;
        currentRole = response.role;
        document.getElementById('share-room-button').disabled = false;
        localStorage.setItem(roomTokenKey, response.token);
        window.streamvorxRoom.role = currentRole;
        window.streamvorxRoom.settings = response.settings || {};
        ownerTools.hidden = !['owner', 'moderator'].includes(currentRole);
        playbackControlSetting.hidden = currentRole !== 'owner';
        everyoneCanControlInput.checked = !!response.settings?.everyoneCanControl;
        updatePlayerPermission();
        renderUsers(response.users || []);
        window.dispatchEvent(new CustomEvent('streamvorx:uploads', { detail: response.uploads || { files: [], active: null } }));
        if (response.screenShare) {
            window.dispatchEvent(new CustomEvent('streamvorx:screen-share-active', { detail: response.screenShare }));
        }
        syncVideo(response.state);
        showRoomStatus('');
    });
});

roomSocket.on('room:users', renderUsers);
roomSocket.on('room:uploads', (uploads) => {
    window.dispatchEvent(new CustomEvent('streamvorx:uploads', { detail: uploads || { files: [], active: null } }));
});
roomSocket.on('room:upload:ready', (file) => {
    window.dispatchEvent(new CustomEvent('streamvorx:room-toast', {
        detail: { message: `${file?.fileName || 'O vídeo'} foi enviado por ${file?.uploaderName || 'um moderador'} e está pronto para assistir.` },
    }));
});
roomSocket.on('room:settings', (settings) => {
    window.streamvorxRoom.settings = settings;
    everyoneCanControlInput.checked = !!settings?.everyoneCanControl;
    updatePlayerPermission();
});
roomSocket.on('chat:message', (message) => {
    const bubble = document.createElement('p');
    const author = document.createElement('strong');
    author.textContent = `${message.name}${message.role === 'owner' ? ' · Dono' : message.role === 'moderator' ? ' · Mod' : ''}: `;
    bubble.append(author, document.createTextNode(message.text));
    chatLog.append(bubble);
    chatLog.scrollTop = chatLog.scrollHeight;
});
roomSocket.on('video:changed', syncVideo);
roomSocket.on('player:sync', syncVideo);
roomSocket.on('room:notice', ({ msg }) => showRoomStatus(msg));
roomSocket.on('room:closed', ({ motivo }) => leaveToRooms(motivo || 'A sala foi encerrada.'));
roomSocket.on('erro', ({ msg }) => showRoomStatus(msg || 'Ocorreu um erro na sala.'));
roomSocket.on('connect_error', () => showRoomStatus('Não foi possível conectar ao servidor.'));
window.addEventListener('streamvorx:youtube-error', () => showRoomStatus('Não foi possível reproduzir esse vídeo do YouTube. Verifique se ele permite incorporação.'));

player.addEventListener('play', () => {
    if (!applyingRemoteState) roomSocket.emit('player:play', { time: player.currentTime });
});
player.addEventListener('pause', () => {
    if (!applyingRemoteState) roomSocket.emit('player:pause', { time: player.currentTime });
});
player.addEventListener('seeked', () => {
    if (!applyingRemoteState) roomSocket.emit('player:seek', { time: player.currentTime });
});

window.addEventListener('streamvorx:youtube-play', (event) => {
    if (!event.detail?.remote) roomSocket.emit('player:play', { time: event.detail?.time || 0 });
});
window.addEventListener('streamvorx:youtube-pause', (event) => {
    if (!event.detail?.remote) roomSocket.emit('player:pause', { time: event.detail?.time || 0 });
});
window.addEventListener('streamvorx:youtube-seek', (event) => {
    if (!event.detail?.remote) roomSocket.emit('player:seek', { time: event.detail?.time || 0 });
});

document.getElementById('leave-room').addEventListener('click', () => {
    window.dispatchEvent(new Event('streamvorx:room-leaving'));
    if (currentRole === 'owner') roomSocket.emit('room:close');
    roomSocket.disconnect();
    localStorage.removeItem(roomTokenKey);
    window.location.assign('../salas/index.html');
});
