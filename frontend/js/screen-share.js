const screenShareButton = document.getElementById('screen-share-button');
const screenShareSettingsButton = document.getElementById('screen-share-settings-button');
const screenShareSettingsDialog = document.getElementById('screen-share-settings-dialog');
const screenShareQualitySelect = document.getElementById('screen-share-quality');
const screenShareFpsSelect = document.getElementById('screen-share-fps');
const screenShareSettingsStatus = document.getElementById('screen-share-settings-status');
const screenShareVideo = document.getElementById('screen-share-video');
const screenShareCaption = document.getElementById('screen-share-caption');
const screenShareShell = document.getElementById('player-shell');
const screenShareRoom = window.streamvorxRoom;
const screenSharePeers = new Map();
const screenSharePreferencesKey = 'streamvorx:screen-share-settings';
const screenQualities = {
    '720': { width: 1280, height: 720 },
    '1080': { width: 1920, height: 1080 },
    '1440': { width: 2560, height: 1440 },
};

function readScreenSharePreferences() {
    try {
        const saved = JSON.parse(localStorage.getItem(screenSharePreferencesKey) || '{}');
        return {
            quality: ['source', ...Object.keys(screenQualities)].includes(String(saved.quality)) ? String(saved.quality) : '1080',
            fps: [15, 24, 30, 60].includes(Number(saved.fps)) ? Number(saved.fps) : 30,
        };
    } catch {
        return { quality: '1080', fps: 30 };
    }
}

let screenSharePreferences = readScreenSharePreferences();
let screenShareSettingsQueue = Promise.resolve();
screenShareQualitySelect.value = screenSharePreferences.quality;
screenShareFpsSelect.value = String(screenSharePreferences.fps);

function getScreenShareConstraints(preferences = screenSharePreferences) {
    const constraints = { frameRate: { ideal: preferences.fps, max: preferences.fps } };
    const quality = screenQualities[preferences.quality];
    if (quality) {
        constraints.width = { ideal: quality.width, max: quality.width };
        constraints.height = { ideal: quality.height, max: quality.height };
    }
    return constraints;
}

function saveScreenSharePreferences(preferences) {
    screenSharePreferences = preferences;
    localStorage.setItem(screenSharePreferencesKey, JSON.stringify(preferences));
}

function showActualScreenSettings(track, prefix = 'Configuração atual') {
    const actual = track?.getSettings?.() || {};
    const dimensions = actual.width && actual.height ? `${actual.width}×${actual.height}` : 'resolução automática';
    const fps = actual.frameRate ? `${Math.round(actual.frameRate)} FPS` : `${screenSharePreferences.fps} FPS máx.`;
    screenShareSettingsStatus.textContent = `${prefix}: ${dimensions}, ${fps}. O navegador pode limitar esses valores.`;
}

let localScreenStream = null;
let activeSharerSocketId = null;
let activeSharerName = '';
let isLocalScreenShare = false;

function canShareScreen() {
    return ['owner', 'moderator'].includes(screenShareRoom.getRole());
}

function updateScreenShareView(stream, name) {
    screenShareVideo.srcObject = stream;
    screenShareVideo.hidden = !stream;
    screenShareCaption.hidden = !stream;
    screenShareCaption.textContent = stream ? `${name} está compartilhando a tela` : '';
    screenShareShell.classList.toggle('screen-sharing-active', !!stream);
    if (stream) screenShareVideo.play().catch(() => {});
}

function updateScreenShareButton() {
    screenShareSettingsButton.disabled = !canShareScreen();
    if (isLocalScreenShare) {
        screenShareButton.disabled = false;
        screenShareButton.textContent = 'Parar compartilhamento';
        screenShareButton.classList.add('is-sharing');
        screenShareButton.setAttribute('aria-pressed', 'true');
    } else if (activeSharerSocketId) {
        screenShareButton.disabled = true;
        screenShareButton.textContent = 'Tela em compartilhamento';
        screenShareButton.classList.remove('is-sharing');
        screenShareButton.setAttribute('aria-pressed', 'false');
    } else {
        screenShareButton.disabled = !canShareScreen();
        screenShareButton.textContent = canShareScreen() ? 'Compartilhar tela' : 'Somente dono/moderador';
        screenShareButton.classList.remove('is-sharing');
        screenShareButton.setAttribute('aria-pressed', 'false');
    }
}

function sendScreenSignal(targetSocketId, signal) {
    screenShareRoom.socket.emit('screen-share:signal', { targetSocketId, signal });
}

function createPeerConnection(peerSocketId) {
    const peer = {
        connection: new RTCPeerConnection({
            iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        }),
        pendingCandidates: [],
    };
    screenSharePeers.set(peerSocketId, peer);
    peer.connection.addEventListener('icecandidate', (event) => {
        if (event.candidate) sendScreenSignal(peerSocketId, { candidate: event.candidate.toJSON() });
    });
    peer.connection.addEventListener('connectionstatechange', () => {
        if (peer.connection.connectionState === 'failed') {
            screenShareCaption.hidden = false;
            screenShareCaption.textContent = 'Não foi possível conectar a tela compartilhada.';
        }
    });
    peer.connection.addEventListener('track', (event) => {
        if (isLocalScreenShare) return;
        const stream = event.streams[0] || new MediaStream([event.track]);
        updateScreenShareView(stream, activeSharerName || 'Um participante');
    });
    return peer;
}

function getPeerConnection(peerSocketId) {
    return screenSharePeers.get(peerSocketId) || createPeerConnection(peerSocketId);
}

async function addPendingCandidates(peer) {
    for (const candidate of peer.pendingCandidates.splice(0)) {
        await peer.connection.addIceCandidate(new RTCIceCandidate(candidate));
    }
}

async function connectToPeer(peerSocketId) {
    if (!localScreenStream || screenSharePeers.has(peerSocketId)) return;
    const peer = createPeerConnection(peerSocketId);
    localScreenStream.getTracks().forEach((track) => peer.connection.addTrack(track, localScreenStream));
    const offer = await peer.connection.createOffer();
    await peer.connection.setLocalDescription(offer);
    sendScreenSignal(peerSocketId, { description: peer.connection.localDescription.toJSON() });
}

async function stopLocalScreenShare(notifyServer = true) {
    if (!isLocalScreenShare) return;
    isLocalScreenShare = false;
    if (notifyServer) screenShareRoom.socket.emit('screen-share:stop');
    localScreenStream?.getTracks().forEach((track) => track.stop());
    localScreenStream = null;
    activeSharerSocketId = null;
    activeSharerName = '';
    screenSharePeers.forEach(({ connection }) => connection.close());
    screenSharePeers.clear();
    updateScreenShareView(null, '');
    updateScreenShareButton();
}

async function startLocalScreenShare() {
    if (!canShareScreen()) {
        updateScreenShareButton();
        return;
    }
    if (!window.isSecureContext || !navigator.mediaDevices?.getDisplayMedia) {
        screenShareCaption.hidden = false;
        screenShareCaption.textContent = 'O compartilhamento de tela precisa de uma página HTTPS.';
        return;
    }

    screenShareCaption.hidden = true;
    screenShareButton.disabled = true;
    let stream;
    try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        const track = stream.getVideoTracks()[0];
        try {
            await track?.applyConstraints?.(getScreenShareConstraints());
            showActualScreenSettings(track, 'Transmitindo');
        } catch {
            screenShareSettingsStatus.textContent = 'A tela foi selecionada, mas o navegador não aceitou os limites escolhidos. A transmissão seguirá com os valores disponíveis.';
        }
        screenShareRoom.socket.timeout(8000).emit('screen-share:start', {}, async (timeoutError, response) => {
            if (timeoutError || !response?.ok) {
                stream.getTracks().forEach((track) => track.stop());
                screenShareRoom.socket.emit('screen-share:stop');
                screenShareCaption.hidden = false;
                screenShareCaption.textContent = response?.erro || 'Não foi possível iniciar o compartilhamento.';
                updateScreenShareButton();
                return;
            }

            localScreenStream = stream;
            activeSharerSocketId = screenShareRoom.socket.id;
            activeSharerName = screenShareRoom.name || 'Você';
            isLocalScreenShare = true;
            if (screenShareShell.classList.contains('youtube-active')) window.streamvorxYouTube?.pause();
            else document.getElementById('player-video').pause();
            updateScreenShareView(localScreenStream, 'Você');
            updateScreenShareButton();
            localScreenStream.getVideoTracks()[0]?.addEventListener('ended', () => stopLocalScreenShare());
            for (const peer of response.peers || []) {
                connectToPeer(peer.socketId).catch(() => {});
            }
        });
    } catch (error) {
        if (stream) stream.getTracks().forEach((track) => track.stop());
        screenShareCaption.hidden = false;
        screenShareCaption.textContent = error.name === 'NotAllowedError'
            ? 'O compartilhamento foi cancelado.'
            : 'Não foi possível acessar a tela.';
        updateScreenShareButton();
    }
}

screenShareButton.addEventListener('click', () => {
    if (isLocalScreenShare) stopLocalScreenShare();
    else startLocalScreenShare();
});

screenShareSettingsButton.addEventListener('click', () => {
    if (!canShareScreen()) return;
    const currentTrack = localScreenStream?.getVideoTracks()[0];
    if (currentTrack) showActualScreenSettings(currentTrack, 'Transmitindo');
    screenShareSettingsDialog.showModal();
});

function changeScreenSharePreferences() {
    const nextPreferences = {
        quality: screenShareQualitySelect.value,
        fps: Number(screenShareFpsSelect.value),
    };
    const track = localScreenStream?.getVideoTracks()[0];

    if (!track?.applyConstraints) {
        saveScreenSharePreferences(nextPreferences);
        screenShareSettingsStatus.textContent = 'Preferências salvas para o próximo compartilhamento.';
        return;
    }

    screenShareSettingsStatus.textContent = 'Aplicando as configurações à transmissão…';
    screenShareSettingsQueue = screenShareSettingsQueue.then(async () => {
        try {
            await track.applyConstraints(getScreenShareConstraints(nextPreferences));
            saveScreenSharePreferences(nextPreferences);
            showActualScreenSettings(track, 'Configuração aplicada');
        } catch {
            screenShareQualitySelect.value = screenSharePreferences.quality;
            screenShareFpsSelect.value = String(screenSharePreferences.fps);
            screenShareSettingsStatus.textContent = 'O navegador não aceitou esses valores. Mantive as configurações anteriores.';
        }
    });
}

screenShareQualitySelect.addEventListener('change', changeScreenSharePreferences);
screenShareFpsSelect.addEventListener('change', changeScreenSharePreferences);

screenShareRoom.socket.on('screen-share:started', ({ ownerSocketId, ownerName }) => {
    activeSharerSocketId = ownerSocketId;
    activeSharerName = ownerName || 'Um participante';
    screenShareCaption.hidden = true;
    updateScreenShareButton();
});

window.addEventListener('streamvorx:screen-share-active', (event) => {
    const share = event.detail;
    if (!share?.ownerSocketId) return;
    activeSharerSocketId = share.ownerSocketId;
    activeSharerName = share.ownerName || 'Um participante';
    screenShareCaption.hidden = true;
    updateScreenShareButton();
});

screenShareRoom.socket.on('screen-share:peer-joined', ({ peerSocketId }) => {
    if (isLocalScreenShare) connectToPeer(peerSocketId).catch(() => {});
});

screenShareRoom.socket.on('screen-share:signal', async ({ fromSocketId, signal }) => {
    try {
        const peer = isLocalScreenShare
            ? screenSharePeers.get(fromSocketId)
            : fromSocketId === activeSharerSocketId ? getPeerConnection(fromSocketId) : null;
        if (!peer) return;

        if (signal.description) {
            await peer.connection.setRemoteDescription(new RTCSessionDescription(signal.description));
            await addPendingCandidates(peer);
            if (signal.description.type === 'offer') {
                const answer = await peer.connection.createAnswer();
                await peer.connection.setLocalDescription(answer);
                sendScreenSignal(fromSocketId, { description: peer.connection.localDescription.toJSON() });
            }
        } else if (signal.candidate) {
            if (peer.connection.remoteDescription) {
                await peer.connection.addIceCandidate(new RTCIceCandidate(signal.candidate));
            } else {
                peer.pendingCandidates.push(signal.candidate);
            }
        }
    } catch {
        screenShareCaption.hidden = false;
        screenShareCaption.textContent = 'A conexão da tela foi interrompida.';
    }
});

screenShareRoom.socket.on('screen-share:stopped', ({ ownerSocketId }) => {
    if (ownerSocketId !== activeSharerSocketId) return;
    if (isLocalScreenShare) {
        stopLocalScreenShare(false);
        return;
    }
    activeSharerSocketId = null;
    activeSharerName = '';
    screenSharePeers.forEach(({ connection }) => connection.close());
    screenSharePeers.clear();
    updateScreenShareView(null, '');
    updateScreenShareButton();
});

screenShareRoom.socket.on('room:closed', () => stopLocalScreenShare(false));
screenShareRoom.socket.on('disconnect', () => stopLocalScreenShare(false));
window.addEventListener('streamvorx:room-role-updated', updateScreenShareButton);
window.addEventListener('streamvorx:room-leaving', () => stopLocalScreenShare(false));
window.addEventListener('beforeunload', () => stopLocalScreenShare(false));
updateScreenShareButton();
