const createRoomButton = document.getElementById('create-room');
const joinStatus = document.getElementById('join-status');
const roomCodeInput = document.getElementById('room-code');
const joinForm = document.getElementById('join-form');
const createForm = document.getElementById('create-form');
const joinUsernameInput = document.getElementById('join-username');
const createUsernameInput = document.getElementById('create-username');
const joinHasPassword = document.getElementById('join-has-password');
const joinPassword = document.getElementById('join-password');
const joinPasswordField = document.getElementById('join-password-field');
const createHasPassword = document.getElementById('create-has-password');
const createPasswordField = document.getElementById('create-password-field');
const createPassword = document.getElementById('create-password');
const pageTitle = document.getElementById('page-title');
const pageDescription = document.getElementById('page-description');
const showJoinButton = document.getElementById('show-join');
const showCreateButton = document.getElementById('show-create');

roomCodeInput.value = (new URLSearchParams(window.location.search).get('code') || '').toUpperCase();
const previousRoomError = sessionStorage.getItem('streamvorx:room-error');
if (previousRoomError) {
    joinStatus.textContent = previousRoomError;
    sessionStorage.removeItem('streamvorx:room-error');
}

function mostrarTela(tela) {
    const criando = tela === 'criar';
    joinForm.hidden = criando;
    createForm.hidden = !criando;
    showJoinButton.classList.toggle('is-active', !criando);
    showCreateButton.classList.toggle('is-active', criando);
    showJoinButton.setAttribute('aria-pressed', String(!criando));
    showCreateButton.setAttribute('aria-pressed', String(criando));
    pageTitle.textContent = criando ? 'Criar uma sala' : 'Entrar em uma sala';
    pageDescription.textContent = criando
        ? 'Escolha seu nome e, se quiser, adicione uma senha para proteger a sala.'
        : 'Informe seu nome e o código da sala. Salas protegidas também pedem senha.';
    joinStatus.textContent = '';
}

showJoinButton.addEventListener('click', () => mostrarTela('entrar'));
showCreateButton.addEventListener('click', () => mostrarTela('criar'));

joinHasPassword.addEventListener('change', () => {
    joinPasswordField.hidden = !joinHasPassword.checked;
    joinPassword.required = joinHasPassword.checked;
    if (!joinHasPassword.checked) joinPassword.value = '';
});

createHasPassword.addEventListener('change', () => {
    createPasswordField.hidden = !createHasPassword.checked;
    createPassword.required = createHasPassword.checked;
    if (!createHasPassword.checked) createPassword.value = '';
});

async function conectarSocket(socket) {
    if (socket.connected) return;
    await new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
    });
}

function irParaSala(roomId, name) {
    const destination = new URL('../sala/index.html', window.location.href);
    destination.searchParams.set('roomId', roomId.toLowerCase());
    destination.searchParams.set('name', name);
    window.location.assign(destination.href);
}

createForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = createUsernameInput.value.trim();
    createRoomButton.disabled = true;
    createRoomButton.textContent = 'Criando sala…';
    joinStatus.textContent = '';
    const socket = io("https://streamvorx.onrender.com");

    try {
        await conectarSocket(socket);
        const response = await new Promise((resolve, reject) => {
            socket.timeout(8000).emit('room:create', {
                name,
                password: createHasPassword.checked ? createPassword.value : '',
            }, (timeoutError, result) => {
                if (timeoutError) return reject(new Error('O servidor demorou para responder.'));
                if (!result?.ok) return reject(new Error(result?.erro || 'Não foi possível criar a sala.'));
                resolve(result);
            });
        });

        localStorage.setItem(`streamvorx:room:${response.roomId.toLowerCase()}`, response.token);
        socket.disconnect();
        irParaSala(response.roomId, name);
    } catch (error) {
        socket.disconnect();
        joinStatus.textContent = error.message || 'Não foi possível conectar ao servidor.';
        createRoomButton.disabled = false;
        createRoomButton.innerHTML = 'Criar sala <span aria-hidden="true">→</span>';
    }
});

joinForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = joinUsernameInput.value.trim();
    const roomId = roomCodeInput.value.trim().toUpperCase();
    const password = joinHasPassword.checked ? joinPassword.value : '';
    joinStatus.textContent = 'Verificando sala…';

    const submitButton = joinForm.querySelector('[type="submit"]');
    submitButton.disabled = true;
    const socket = io("https://streamvorx.onrender.com");
    try {
        await conectarSocket(socket);

        const tokenKey = `streamvorx:room:${roomId.toLowerCase()}`;
        const response = await new Promise((resolve, reject) => {
            socket.timeout(8000).emit('room:join', {
                roomId,
                name,
                password,
                token: localStorage.getItem(tokenKey),
            }, (timeoutError, result) => {
                if (timeoutError) return reject(new Error('O servidor demorou para responder.'));
                if (!result?.ok) return reject(new Error(result?.erro || 'Não foi possível entrar na sala.'));
                resolve(result);
            });
        });

        localStorage.setItem(tokenKey, response.token);
        socket.disconnect();
        irParaSala(roomId, name);
    } catch (error) {
        socket.disconnect();
        joinStatus.textContent = error.message || 'Não foi possível conectar ao servidor.';
        submitButton.disabled = false;
    }
});
