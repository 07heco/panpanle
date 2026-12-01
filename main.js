// Electron 桌面壳：启动数据代理服务并打开窗口
const { app, BrowserWindow, dialog } = require('electron');
const path = require('node:path');
const { startServer, stopServer, hasBuiltFrontend } = require('./server');

function createWindow(port) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    title: '盘盘乐',
    icon: path.join(__dirname, 'frontend', 'legacy', 'assets', 'panpanle.ico'),
    webPreferences: { contextIsolation: true }
  });
  win.setMenuBarVisibility(false);
  const workspace = hasBuiltFrontend() ? '/terminal/' : '/';
  return win.loadURL(`http://localhost:${port}${workspace}`);
}

app.whenReady().then(async () => {
  const { port } = await startServer({ host: 'localhost' });
  await createWindow(port);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(port).catch(error => dialog.showErrorBox('盘盘乐页面加载失败', error.message));
    }
  });
}).catch(error => {
  dialog.showErrorBox('盘盘乐启动失败', error.code === 'EADDRINUSE'
    ? '本地端口已被占用，请先关闭正在运行的盘盘乐服务。'
    : error.message);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', stopServer);
