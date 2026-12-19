(() => {
    const hostname = window.location.hostname;
    const isLocal = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
    const serverUrl = isLocal ? 'http://127.0.0.1:3000' : 'https://streamvorx.onrender.com';

    window.STREAMVORX_SERVER_URL = serverUrl;
    document.write(`<script src="${serverUrl}/socket.io/socket.io.js"><\/script>`);
})();
