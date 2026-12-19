(() => {
    let player = null;
    let apiLoading = false;
    let isReady = false;
    let currentVideoId = null;
    let latestSync = { time: 0, playing: false };
    let suppressEventsUntil = 0;
    let syncTimer = null;

    function emit(name, remote = false) {
        window.dispatchEvent(new CustomEvent(name, {
            detail: { time: player?.getCurrentTime?.() || 0, remote },
        }));
    }

    function applySync() {
        if (!isReady || !player || !currentVideoId) return;
        suppressEventsUntil = Date.now() + 1400;
        const currentTime = player.getCurrentTime() || 0;
        if (Math.abs(currentTime - latestSync.time) > 1.5) player.seekTo(latestSync.time, true);
        if (latestSync.playing) player.playVideo();
        else player.pauseVideo();
    }

    function scheduleSync() {
        clearTimeout(syncTimer);
        syncTimer = window.setTimeout(applySync, 350);
    }

    function createPlayer() {
        if (!window.YT?.Player || !currentVideoId || player) return;
        player = new YT.Player('youtube-player', {
            width: '100%',
            height: '100%',
            videoId: currentVideoId,
            playerVars: {
                autoplay: 0,
                controls: 0,
                enablejsapi: 1,
                origin: window.location.origin,
                playsinline: 1,
                rel: 0,
            },
            events: {
                onReady() {
                    isReady = true;
                    window.dispatchEvent(new Event('streamvorx:media-ready'));
                    scheduleSync();
                },
                onStateChange(event) {
                    const remote = Date.now() < suppressEventsUntil;
                    if (event.data === YT.PlayerState.PLAYING) emit('streamvorx:youtube-play', remote);
                    if ([YT.PlayerState.PAUSED, YT.PlayerState.ENDED].includes(event.data)) emit('streamvorx:youtube-pause', remote);
                    window.dispatchEvent(new CustomEvent('streamvorx:youtube-state', { detail: { state: event.data, remote } }));
                },
                onError() {
                    window.dispatchEvent(new Event('streamvorx:youtube-error'));
                },
            },
        });
    }

    function ensureApi() {
        if (window.YT?.Player) {
            createPlayer();
            return;
        }
        if (apiLoading) return;
        apiLoading = true;
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        script.onerror = () => window.dispatchEvent(new Event('streamvorx:youtube-error'));
        document.head.append(script);
        window.onYouTubeIframeAPIReady = createPlayer;
    }

    window.streamvorxYouTube = {
        load(videoId) {
            if (videoId === currentVideoId) return;
            currentVideoId = videoId;
            latestSync = { time: 0, playing: false };
            if (isReady && player) {
                player.cueVideoById(videoId);
                scheduleSync();
            } else {
                ensureApi();
            }
        },
        clear() {
            suppressEventsUntil = Date.now() + 1800;
            if (player && isReady) player.stopVideo();
            currentVideoId = null;
            latestSync = { time: 0, playing: false };
        },
        sync(state) {
            latestSync = { time: Math.max(0, Number(state.time) || 0), playing: !!state.playing };
            if (isReady) scheduleSync();
        },
        isReady: () => isReady,
        getCurrentTime: () => isReady ? player.getCurrentTime() || 0 : 0,
        getDuration: () => isReady ? player.getDuration() || 0 : 0,
        isPlaying: () => isReady && player.getPlayerState() === YT.PlayerState.PLAYING,
        play: () => { if (isReady) player.playVideo(); },
        pause: () => { if (isReady) player.pauseVideo(); },
        seekTo: (time) => {
            if (!isReady) return;
            player.seekTo(time, true);
            emit('streamvorx:youtube-seek');
        },
        getVolume: () => isReady ? player.getVolume() / 100 : 1,
        setVolume: (volume) => { if (isReady) player.setVolume(Math.round(volume * 100)); },
        isMuted: () => isReady && player.isMuted(),
        mute: () => { if (isReady) player.mute(); },
        unMute: () => { if (isReady) player.unMute(); },
    };

    window.setInterval(() => {
        if (isReady) window.dispatchEvent(new Event('streamvorx:youtube-time'));
    }, 500);
})();
