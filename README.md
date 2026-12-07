# dockterm

Windows 上的小 SSH 终端：会话管理 + 密码记忆 + 快速命令 + ZMODEM 传文件。
A small Windows SSH terminal with password memory, quick commands and ZMODEM file transfer.

会话存在本机，密码用 Windows DPAPI 按「IP + 端口 + 用户名」加密，不进会话文件。

## 运行

```bat
npm install
start.bat
```

`start.bat` 会先 `npm run build`（esbuild 打包 `renderer/app.js` → `renderer/bundle.js`），再起 Electron。开发时直接 `npm start` 一样。

依赖 Windows 自带组件：`C:\Windows\System32\OpenSSH\ssh.exe`、PowerShell（DPAPI）、Node.js（`D:\nodejs\node.exe` 或 `C:\Program Files\nodejs\node.exe`，或用 `DOCKTERM_NODE` 指定）。

## 打包成免安装的 exe

```bat
node pack.js
```

产出 `release\dockterm.exe`（绿色版，把 Electron 运行时和应用文件复制成一层目录）。

## 数据在哪

`%APPDATA%\dockterm\`。`sessions.json` 没有密码；删掉 `vault.json` 就清空全部密码。`api.json` 是每次启动重新生成的本机 HTTP API 地址和 token，见 [API.md](API.md)。

## 行为说明

- 第一次在 `password:` 或 `[sudo] password` 后输入，会记住。拒绝后再输入会覆盖。
- 会话快捷键只在当前画面是密码提示时填入，避免把密码打进 shell。
- 右侧快速命令对所有会话共用。双击一条，就按顺序发到当前窗口；一行一条命令。右键可编辑或删除。
- 上传发 `rz`，下载填远端路径后发 `sz`。远端要有 `lrzsz`。收到的文件进设置里的下载目录。

## 目录

```
src/            Electron 主进程
  main.js         IPC、会话、密码提示识别、本机 HTTP API
  pty.js          WinPTY（通过 koffi 调 ConPTY）
  vault.js        DPAPI 加解密密码
  prompt.js       识别 password:/[sudo] password 提示
  zmodem-feed.js  ZMODEM 收发
renderer/       界面（xterm.js）；app.js 是源码，bundle.js 是构建产物
src/*-check.js  在 Windows 上跑的手工自检脚本
```

## 测试

```bat
npm test
```

纯逻辑单测（`prompt.js`、`zmodem-feed.js`），跨平台可跑。涉及 ConPTY / DPAPI / ssh 的部分用 `node src/pty-check.js`、`node src/vault-check.js` 等在 Windows 上单独验证。

## License

MIT
