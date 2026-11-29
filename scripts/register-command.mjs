// Registers one user-installed message command. Other commands on the application are preserved.
const api = 'https://discord.com/api/v10';
const id = process.env.DISCORD_CLIENT_ID;
const secret = process.env.DISCORD_CLIENT_SECRET;
if (!id || !secret) throw new Error('Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET before registering the command.');
const token = await fetch(api + '/oauth2/token', {
  method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64') },
  body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'applications.commands.update' }),
});
if (!token.ok) throw new Error('Discord could not authorize command registration (HTTP ' + token.status + ').');
const response = await fetch(api + '/applications/' + id + '/commands', {
  method: 'POST',
  headers: { Authorization: 'Bearer ' + (await token.json()).access_token, 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'Save to catalog', type: 3, integration_types: [1], contexts: [0] }),
});
if (!response.ok) throw new Error('Command registration failed (HTTP ' + response.status + ').');
const command = await response.json();
if (command.type !== 3 || command.name !== 'Save to catalog' || !command.integration_types?.includes(1)) {
  throw new Error('Discord returned an unexpected command configuration.');
}
console.log('Registered Save to catalog. Install it to your Discord account:');
console.log('https://discord.com/oauth2/authorize?client_id=' + id + '&integration_type=1&scope=applications.commands');
