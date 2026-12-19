const videoPlayer = document.getElementById('player-video');
const playerShell = document.getElementById('player-shell');
const playToggle = document.getElementById('video-play-toggle');
const seekBar = document.getElementById('video-seek');
const currentTimeLabel = document.getElementById('video-current-time');
const durationLabel = document.getElementById('video-duration');
const muteToggle = document.getElementById('video-mute-toggle');
const volumeSlider = document.getElementById('video-volume');
const fullscreenButton = document.getElementById('video-fullscreen');
let controlsHideTimer;

function mostrarControles() {
    playerShell.classList.remove('controls-hidden');
    clearTimeout(controlsHideTimer);
    if (!videoPlayer.paused) {
        controlsHideTimer = window.setTimeout(() => {
            const focoDeTeclado = playerShell.matches(':focus-visible') || playerShell.querySelector(':focus-visible');
            if (!videoPlayer.paused && !focoDeTeclado) {
                playerShell.classList.add('controls-hidden');
            }
        }, 1500);
    }
}

function manterControlesVisiveis() {
    clearTimeout(controlsHideTimer);
    playerShell.classList.remove('controls-hidden');
}

function esconderControles() {
    clearTimeout(controlsHideTimer);
    if (playerShell.matches(':focus-visible') || playerShell.querySelector(':focus-visible')) return;
    playerShell.classList.add('controls-hidden');
}

function tempoFormatado(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remainder = total % 60;
    return hours > 0
        ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
        : `${minutes}:${String(remainder).padStart(2, '0')}`;
}

function atualizarPermissoesPlayer() {
    const canControl = !!window.streamvorxRoom?.canControl;
    const hasVideo = !!videoPlayer.getAttribute('src');
    playToggle.disabled = !canControl || !hasVideo;
    seekBar.disabled = !canControl || !Number.isFinite(videoPlayer.duration);
}

function atualizarProgresso() {
    const duration = videoPlayer.duration;
    const current = videoPlayer.currentTime;
    currentTimeLabel.textContent = tempoFormatado(current);
    durationLabel.textContent = tempoFormatado(duration);
    if (!seekBar.matches(':active') && Number.isFinite(duration) && duration > 0) {
        seekBar.value = String(Math.round((current / duration) * 1000));
    }
    atualizarPermissoesPlayer();
}

function atualizarBotaoPlay() {
    const playing = !videoPlayer.paused;
    playToggle.textContent = playing ? 'Ⅱ' : '▶';
    playToggle.setAttribute('aria-label', playing ? 'Pausar' : 'Reproduzir');
    playToggle.title = playing ? 'Pausar vídeo' : 'Reproduzir vídeo';
    if (playing) mostrarControles();
    else manterControlesVisiveis();
}

playToggle.addEventListener('click', () => {
    if (!window.streamvorxRoom?.canControl) return;
    if (videoPlayer.paused) videoPlayer.play().catch(() => {});
    else videoPlayer.pause();
});

seekBar.addEventListener('input', () => {
    const duration = videoPlayer.duration;
    if (!Number.isFinite(duration)) return;
    currentTimeLabel.textContent = tempoFormatado((Number(seekBar.value) / 1000) * duration);
});

seekBar.addEventListener('change', () => {
    if (!window.streamvorxRoom?.canControl || !Number.isFinite(videoPlayer.duration)) return;
    videoPlayer.currentTime = (Number(seekBar.value) / 1000) * videoPlayer.duration;
});

volumeSlider.addEventListener('input', () => {
    videoPlayer.volume = Number(volumeSlider.value);
    videoPlayer.muted = videoPlayer.volume === 0;
    atualizarBotaoMute();
});

function atualizarBotaoMute() {
    const muted = videoPlayer.muted || videoPlayer.volume === 0;
    muteToggle.textContent = muted ? '◖×' : '◖';
    muteToggle.setAttribute('aria-label', muted ? 'Ativar som' : 'Silenciar');
    muteToggle.title = muted ? 'Ativar som' : 'Silenciar';
}

muteToggle.addEventListener('click', () => {
    videoPlayer.muted = !videoPlayer.muted;
    if (!videoPlayer.muted && videoPlayer.volume === 0) {
        videoPlayer.volume = 0.7;
        volumeSlider.value = '0.7';
    }
    atualizarBotaoMute();
});

fullscreenButton.addEventListener('click', async () => {
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await playerShell.requestFullscreen();
    } catch {}
});

document.addEventListener('fullscreenchange', () => {
    const isFullscreen = document.fullscreenElement === playerShell;
    fullscreenButton.textContent = isFullscreen ? '↙' : '⛶';
    fullscreenButton.setAttribute('aria-label', isFullscreen ? 'Sair da tela cheia' : 'Tela cheia');
    fullscreenButton.title = isFullscreen ? 'Sair da tela cheia' : 'Tela cheia';
});

videoPlayer.addEventListener('loadedmetadata', atualizarProgresso);
videoPlayer.addEventListener('durationchange', atualizarProgresso);
videoPlayer.addEventListener('timeupdate', atualizarProgresso);
videoPlayer.addEventListener('play', atualizarBotaoPlay);
videoPlayer.addEventListener('pause', atualizarBotaoPlay);
videoPlayer.addEventListener('ended', atualizarBotaoPlay);
window.addEventListener('streamvorx:player-permissions', atualizarPermissoesPlayer);
playerShell.addEventListener('pointermove', mostrarControles);
playerShell.addEventListener('pointerdown', mostrarControles);
playerShell.addEventListener('pointerleave', (event) => {
    if (event.buttons === 0) esconderControles();
});
playerShell.addEventListener('touchstart', mostrarControles, { passive: true });
playerShell.addEventListener('focusin', (event) => {
    if (event.target.matches(':focus-visible')) manterControlesVisiveis();
    else mostrarControles();
});
playerShell.addEventListener('focusout', () => {
    if (!playerShell.matches(':focus-within')) mostrarControles();
});

document.addEventListener('keydown', (event) => {
    if (event.code !== 'Space' || event.repeat) return;
    const target = event.target;
    if (target.matches('input, textarea, select') || target.isContentEditable) return;
    if (!playerShell.matches(':hover') && !playerShell.contains(document.activeElement)) return;

    event.preventDefault();
    if (!window.streamvorxRoom?.canControl) return;
    if (videoPlayer.paused) videoPlayer.play().catch(() => {});
    else videoPlayer.pause();
});

atualizarBotaoPlay();
atualizarBotaoMute();
atualizarProgresso();
