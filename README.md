# Streamvorx

Aplicação para assistir a vídeos e conversar em salas compartilhadas. O front-end está separado do servidor Node.js, que usa Socket.IO para comunicação em tempo real.

## Executar localmente

Requisitos: Node.js 20 ou superior.

```powershell
cd backend
npm install
npm start
```

Abra <http://localhost:3000>. O servidor entrega as páginas do diretório `frontend` e mantém a comunicação Socket.IO na mesma origem.

## Estrutura

```text
Streamvorx/
├── backend/
│   ├── server.js
│   ├── test-client.js
│   └── uploads/       # vídeos enviados (ignorado pelo Git)
├── frontend/
│   ├── inicio/
│   ├── sala/
│   ├── salas/
│   ├── sobre/
│   ├── css/
│   └── js/
└── README.md
```

## Salas e cargos

- Qualquer pessoa pode criar uma sala; quem cria recebe o cargo de dono.
- Cada sala recebe um código aleatório no padrão `LLL9L`, como `XZX9X`. O dono pode proteger a entrada com uma senha digitada manualmente de até 10 caracteres.
- Participantes entram usando o código e, quando configurada, a senha. O dono pode promovê-los a moderador ou rebaixá-los.
- O servidor valida as alterações de cargo, a troca de vídeo, o upload e as configurações do player. A interface não é a autoridade de permissão.
- Dono e moderadores controlam o player. O dono pode permitir que todos controlem o vídeo nas configurações.
- Dono e moderadores podem trocar o vídeo por link ou upload; somente o dono administra cargos e configurações.
- O chat e o estado do player são separados por sala.
- O cabeçalho da sala oferece um botão para copiar o link de convite; o link inclui o código, nunca a senha.
- Atualizar a página desconecta o usuário momentaneamente; o dono tem 15 segundos para reconectar antes de a sala ser encerrada.

## Vídeos

O dono ou um moderador pode informar um link direto para uma mídia que o navegador consiga reproduzir ou enviar um arquivo MP4, WebM, OGG, MOV ou MKV de até 500 MB. Os envios ficam em `backend/uploads` e são publicados na sala. A reprodução de certos formatos depende do navegador e do codec do arquivo.

As salas e os cargos ficam em memória; reiniciar o servidor encerra as salas. Os arquivos enviados ficam no disco local. Para produção, configure `ALLOWED_ORIGIN` com a origem do site e use armazenamento persistente para os vídeos.

## Verificações

```powershell
cd backend
npm test
```

O teste de integração inicia uma instância local e verifica a entrega do front-end, entrada em sala, permissões de cargo e player, além do upload restrito ao dono.
