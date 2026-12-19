const roomParams = new URLSearchParams(window.location.search);
const roomId = (roomParams.get('roomId') || roomParams.get('code') || '').trim().toLowerCase();
const userName = (roomParams.get('name') || roomParams.get('username') || '').trim();
const roomTokenKey = `streamvorx:room:${roomId}`;
const savedRoomToken = localStorage.getItem(roomTokenKey);
const roomSocket = io("https://streamvorx.onrender.com");
const chatLog = document.getElementById('chat');
const chatInput = document.getElementById('chat-input');
const player = document.getElementById('player-video');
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
    roomId,
    getToken: () => localStorage.getItem(roomTokenKey),
    getRole: () => currentRole,
    settings: {},
    canControl: false,
};

function updatePlayerPermission() {
    const canControl = currentRole === 'owner' || currentRole === 'moderator' || !!window.streamvorxRoom.settings?.everyoneCanControl;
    window.streamvorxRoom.canControl = canControl;
    player.controls = false;
    window.dispatchEvent(new Event('streamvorx:player-permissions'));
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
    if (!state?.videoUrl) return;
    if (state.videoUrl !== lastVideoUrl) {
        lastVideoUrl = state.videoUrl;
        player.src = state.videoUrl;
        player.load();
    }

    if (!Number.isFinite(state.time)) return;
    applyingRemoteState = true;
    if (Math.abs(player.currentTime - state.time) > 1.25) player.currentTime = state.time;
    if (state.playing) player.play().catch(() => {});
    else player.pause();
    window.setTimeout(() => { applyingRemoteState = false; }, 500);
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
        syncVideo(response.state);
        showRoomStatus('');
    });
});

roomSocket.on('room:users', renderUsers);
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

player.addEventListener('play', () => {
    if (!applyingRemoteState) roomSocket.emit('player:play', { time: player.currentTime });
});
player.addEventListener('pause', () => {
    if (!applyingRemoteState) roomSocket.emit('player:pause', { time: player.currentTime });
});
player.addEventListener('seeked', () => {
    if (!applyingRemoteState) roomSocket.emit('player:seek', { time: player.currentTime });
});

document.getElementById('leave-room').addEventListener('click', () => {
    if (currentRole === 'owner') roomSocket.emit('room:close');
    roomSocket.disconnect();
    localStorage.removeItem(roomTokenKey);
    window.location.assign('../salas/index.html');
});
