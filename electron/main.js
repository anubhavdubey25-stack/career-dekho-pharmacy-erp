const { app, BrowserWindow, ipcMain } = require('electron');
const { machineIdSync } = require('node-machine-id');
const LIVE_POS_URL = 'https://YOUR-LIVE-APP-URL.onrender.com/pos.html';
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 1366,
    height: 820,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: require('path').join(__dirname, 'preload.js')
    }
  });
  win.loadURL(LIVE_POS_URL);
});
ipcMain.handle('get-machine-id', () => machineIdSync({ original: true }));