const videoPlayer = document.getElementById('player-video');
const controlsPlayerShell = document.getElementById('player-shell');
const playToggle = document.getElementById('video-play-toggle');
const seekBar = document.getElementById('video-seek');
const currentTimeLabel = document.getElementById('video-current-time');
const durationLabel = document.getElementById('video-duration');
const muteToggle = document.getElementById('video-mute-toggle');
const volumeSlider = document.getElementById('video-volume');
const fullscreenButton = document.getElementById('video-fullscreen');
let controlsHideTimer;

function youtubeAtivo() { return controlsPlayerShell.classList.contains('youtube-active'); }
function podeControlarPlayer() {
    return !!window.streamvorxRoom?.canControl
        || ['owner', 'moderator'].includes(window.streamvorxRoom?.getRole?.())
        || !!window.streamvorxRoom?.settings?.everyoneCanControl;
}
function duracaoVideo() { return youtubeAtivo() ? window.streamvorxYouTube?.getDuration() || 0 : videoPlayer.duration; }
function tempoAtualVideo() { return youtubeAtivo() ? window.streamvorxYouTube?.getCurrentTime() || 0 : videoPlayer.currentTime; }
function videoPausado() { return youtubeAtivo() ? !window.streamvorxYouTube?.isPlaying() : videoPlayer.paused; }
function reproduzirVideo() {
    if (youtubeAtivo()) window.streamvorxYouTube?.play();
    else videoPlayer.play().catch(() => {});
}
function pausarVideo() {
    if (youtubeAtivo()) window.streamvorxYouTube?.pause();
    else videoPlayer.pause();
}

function mostrarControles() {
    controlsPlayerShell.classList.remove('controls-hidden');
    clearTimeout(controlsHideTimer);
    if (!videoPausado()) {
        controlsHideTimer = window.setTimeout(() => {
            const focoDeTeclado = controlsPlayerShell.matches(':focus-visible') || controlsPlayerShell.querySelector(':focus-visible');
            if (!videoPausado() && !focoDeTeclado) {
                controlsPlayerShell.classList.add('controls-hidden');
            }
        }, 1500);
    }
}

function manterControlesVisiveis() {
    clearTimeout(controlsHideTimer);
    controlsPlayerShell.classList.remove('controls-hidden');
}

function esconderControles() {
    clearTimeout(controlsHideTimer);
    if (controlsPlayerShell.matches(':focus-visible') || controlsPlayerShell.querySelector(':focus-visible')) return;
    controlsPlayerShell.classList.add('controls-hidden');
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
    const hasVideo = youtubeAtivo()
        ? !!window.streamvorxYouTube?.isReady()
        : !!(window.streamvorxRoom?.videoUrl || videoPlayer.currentSrc || videoPlayer.getAttribute('src'));
    const duration = duracaoVideo();
    playToggle.disabled = !podeControlarPlayer() || !hasVideo;
    seekBar.disabled = !podeControlarPlayer() || !Number.isFinite(duration) || duration <= 0;
}

function atualizarProgresso() {
    const duration = duracaoVideo();
    const current = tempoAtualVideo();
    currentTimeLabel.textContent = tempoFormatado(current);
    durationLabel.textContent = tempoFormatado(duration);
    if (!seekBar.matches(':active') && Number.isFinite(duration) && duration > 0) {
        seekBar.value = String(Math.round((current / duration) * 1000));
    }
    atualizarPermissoesPlayer();
}

function atualizarBotaoPlay() {
    const playing = !videoPausado();
    playToggle.textContent = playing ? 'Ⅱ' : '▶';
    playToggle.setAttribute('aria-label', playing ? 'Pausar' : 'Reproduzir');
    playToggle.title = playing ? 'Pausar vídeo' : 'Reproduzir vídeo';
    if (playing) mostrarControles();
    else manterControlesVisiveis();
}

playToggle.addEventListener('click', () => {
    if (!podeControlarPlayer()) return;
    if (videoPausado()) reproduzirVideo();
    else pausarVideo();
});

seekBar.addEventListener('input', () => {
    const duration = duracaoVideo();
    if (!Number.isFinite(duration)) return;
    currentTimeLabel.textContent = tempoFormatado((Number(seekBar.value) / 1000) * duration);
});

seekBar.addEventListener('change', () => {
    const duration = duracaoVideo();
    if (!podeControlarPlayer() || !Number.isFinite(duration)) return;
    const nextTime = (Number(seekBar.value) / 1000) * duration;
    if (youtubeAtivo()) window.streamvorxYouTube?.seekTo(nextTime);
    else videoPlayer.currentTime = nextTime;
});

volumeSlider.addEventListener('input', () => {
    const volume = Number(volumeSlider.value);
    if (youtubeAtivo()) {
        window.streamvorxYouTube?.setVolume(volume);
        if (volume === 0) window.streamvorxYouTube?.mute();
        else window.streamvorxYouTube?.unMute();
    } else {
        videoPlayer.volume = volume;
        videoPlayer.muted = volume === 0;
    }
    atualizarBotaoMute();
});

function atualizarBotaoMute() {
    const volume = youtubeAtivo() ? window.streamvorxYouTube?.getVolume() ?? 1 : videoPlayer.volume;
    const muted = youtubeAtivo()
        ? !!window.streamvorxYouTube?.isMuted() || volume === 0
        : videoPlayer.muted || volume === 0;
    volumeSlider.value = String(volume);
    muteToggle.textContent = muted ? '◖×' : '◖';
    muteToggle.setAttribute('aria-label', muted ? 'Ativar som' : 'Silenciar');
    muteToggle.title = muted ? 'Ativar som' : 'Silenciar';
}

muteToggle.addEventListener('click', () => {
    const muted = youtubeAtivo() ? window.streamvorxYouTube?.isMuted() : videoPlayer.muted;
    if (youtubeAtivo()) {
        if (muted) window.streamvorxYouTube?.unMute();
        else window.streamvorxYouTube?.mute();
    } else {
        videoPlayer.muted = !videoPlayer.muted;
    }
    const volume = youtubeAtivo() ? window.streamvorxYouTube?.getVolume() || 0 : videoPlayer.volume;
    const nowMuted = youtubeAtivo() ? window.streamvorxYouTube?.isMuted() : videoPlayer.muted;
    if (!nowMuted && volume === 0) {
        if (youtubeAtivo()) window.streamvorxYouTube?.setVolume(0.7);
        else videoPlayer.volume = 0.7;
        volumeSlider.value = '0.7';
    }
    atualizarBotaoMute();
});

fullscreenButton.addEventListener('click', async () => {
    try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await controlsPlayerShell.requestFullscreen();
    } catch {}
});

document.addEventListener('fullscreenchange', () => {
    const isFullscreen = document.fullscreenElement === controlsPlayerShell;
    fullscreenButton.textContent = isFullscreen ? '↙' : '⛶';
    fullscreenButton.setAttribute('aria-label', isFullscreen ? 'Sair da tela cheia' : 'Tela cheia');
    fullscreenButton.title = isFullscreen ? 'Sair da tela cheia' : 'Tela cheia';
});

videoPlayer.addEventListener('loadedmetadata', atualizarProgresso);
videoPlayer.addEventListener('loadstart', atualizarPermissoesPlayer);
videoPlayer.addEventListener('loadeddata', atualizarPermissoesPlayer);
videoPlayer.addEventListener('canplay', atualizarPermissoesPlayer);
videoPlayer.addEventListener('emptied', atualizarPermissoesPlayer);
videoPlayer.addEventListener('durationchange', atualizarProgresso);
videoPlayer.addEventListener('timeupdate', atualizarProgresso);
videoPlayer.addEventListener('play', atualizarBotaoPlay);
videoPlayer.addEventListener('pause', atualizarBotaoPlay);
videoPlayer.addEventListener('ended', atualizarBotaoPlay);
window.addEventListener('streamvorx:player-permissions', atualizarPermissoesPlayer);
window.addEventListener('streamvorx:media-source', atualizarProgresso);
window.addEventListener('streamvorx:media-ready', () => {
    atualizarProgresso();
    atualizarBotaoMute();
});
window.addEventListener('streamvorx:youtube-time', atualizarProgresso);
window.addEventListener('streamvorx:youtube-state', atualizarBotaoPlay);
controlsPlayerShell.addEventListener('pointermove', mostrarControles);
controlsPlayerShell.addEventListener('pointerdown', mostrarControles);
controlsPlayerShell.addEventListener('pointerleave', (event) => {
    if (event.buttons === 0) esconderControles();
});
controlsPlayerShell.addEventListener('touchstart', mostrarControles, { passive: true });
controlsPlayerShell.addEventListener('focusin', (event) => {
    if (event.target.matches(':focus-visible')) manterControlesVisiveis();
    else mostrarControles();
});
controlsPlayerShell.addEventListener('focusout', () => {
    if (!controlsPlayerShell.matches(':focus-within')) mostrarControles();
});

document.addEventListener('keydown', (event) => {
    if (event.code !== 'Space' || event.repeat) return;
    const target = event.target;
    if (target.matches('input, textarea, select') || target.isContentEditable) return;
    if (!controlsPlayerShell.matches(':hover') && !controlsPlayerShell.contains(document.activeElement)) return;

    event.preventDefault();
    if (!podeControlarPlayer()) return;
    if (videoPausado()) reproduzirVideo();
    else pausarVideo();
});

atualizarBotaoPlay();
atualizarBotaoMute();
atualizarProgresso();
