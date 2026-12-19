const settingsDialog = document.getElementById('settings-dialog');
const openSettingsButton = document.getElementById('open-settings');
const chatFontSize = document.getElementById('chat-font-size');
const chatFontSizeValue = document.getElementById('chat-font-size-value');
const chatSpacing = document.getElementById('chat-spacing');
const everyoneCanControl = document.getElementById('everyone-can-control');

openSettingsButton.addEventListener('click', () => {
    settingsDialog.showModal();
});

chatFontSize.addEventListener('input', () => {
    const size = Number(chatFontSize.value);
    document.documentElement.style.setProperty('--chat-font-size', `${size}px`);
    chatFontSizeValue.value = `${size} px`;
});

chatSpacing.addEventListener('change', () => {
    document.body.classList.toggle('chat-compact', chatSpacing.value === 'compact');
});

everyoneCanControl.addEventListener('change', () => {
    const room = window.streamvorxRoom;
    const value = everyoneCanControl.checked;
    room.socket.timeout(6000).emit('room:settings', { everyoneCanControl: value }, (timeoutError, response) => {
        if (timeoutError || !response?.ok) {
            everyoneCanControl.checked = !value;
            return;
        }
        room.settings = response.settings;
    });
});
