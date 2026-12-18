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

窗口默认**最大化启动**（跟 Xshell 一样）。这不是为了好看：远端 pty 尺寸只在连接时同步一次，窗口一最大化就基本不再改尺寸，也就不会碰到「拖完窗口要重连」那条限制。真要改尺寸（还原/缩放字号），点「重连」重新同步即可。

依赖 Windows 自带组件：`C:\Windows\System32\OpenSSH\ssh.exe`、PowerShell（DPAPI）、Node.js（`D:\nodejs\node.exe` 或 `C:\Program Files\nodejs\node.exe`，或用 `DOCKTERM_NODE` 指定）。

## 本地安装（改完代码就跑这个）

```bat
npm run pack
```

先 esbuild 打包前端，再刷新 `release\dockterm.exe` 那份绿色版：平时只重拷应用文件（秒级），exe 路径不变，快捷方式不用改。`--full` 连 Electron 运行时一起重拷（改了依赖时用），`--zip` 才产出发布包。打包前先关掉正在运行的 dockterm（koffi 的 `.node` 被内存映射，覆盖会失败），脚本会直接提醒你。

打包同时会用 `rcedit` 把 `build\dockterm.ico` 写进 `dockterm.exe` 的图标资源，并填上版本号和产品信息。这一步不能省：**Windows 任务栏按钮取的是 exe 自带的图标资源**，不是 `BrowserWindow` 的 `icon`（那个只管窗口标题栏和 Alt+Tab），而 `electron.exe` 改名成 `dockterm.exe` 后里面还是 Electron 的原子标。

`build\dockterm.ico` 由 `python3 build/make-ico.py` 从 `build\dockterm.png` 生成（16/24/32/48/64/128/256）。**别用 PIL 直接 `save("x.ico")`** —— 它会把所有尺寸都写成 PNG 压缩条目，而 Windows 只保证 256 用 PNG，小尺寸需要 BMP/DIB + AND 掩码，否则任务栏/快捷方式会拿 16x16 去放大，看起来糊。改 logo 后重跑这个脚本 + `node pack.js` 即可。

改完图标如果任务栏还是旧的，是 Windows 图标缓存：跑 `ie4uinit.exe -show`，或清 `%localappdata%\Microsoft\Windows\Explorer\iconcache*` 后重启 Explorer。已固定到任务栏的快捷方式（`%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\`）里存着旧名字/旧图标引用，得删掉重建或直接取消固定再固定一次。

## 数据在哪

`%APPDATA%\dockterm\`。`sessions.json` 没有密码；删掉 `vault.json` 就清空全部密码。`api.json` 是每次启动重新生成的本机 HTTP API 地址和 token，见 [API.md](API.md)。

## 行为说明

- 第一次在 `password:` 或 `[sudo] password` 后输入，会记住。拒绝后再输入会覆盖。
- 会话快捷键只在当前画面是密码提示时填入，避免把密码打进 shell。
- 右侧快速命令对所有会话共用。双击一条，就按顺序发到当前窗口；一行一条命令。右键可编辑或删除。
- 上传发 `rz`，下载填远端路径后发 `sz`。远端要有 `lrzsz`。收到的文件进设置里的下载目录。
- **右键会话标签 → 复制会话**（Xshell 同款）：同一台服务器再开一条独立连接，标签显示 `名称 (2)`、`(3)`…，侧栏不新增条目；每条连接是独立 shell，密码记忆/快速命令/尺寸同步照常。右键也有「关闭」。删除侧栏会话会断开它的全部连接。
- **右键会话 / 会话标签 → 复制连接信息**：把 `IP / 端口 / 用户名 / 密码` 一次性拷进剪贴板，方便分享给别人；存过密码的会话会先要求输入当前 Windows 登录密码（与查看已存密码同一道闸门），免密或未存密码的会话直接拷且不带密码行。经跳板机的会话会附一行跳板备注（对方仍需能连上目标机）。注意密码进了剪贴板后，Windows 剪贴板历史（Win+V）也可能留有副本，分享完可自行清除。
- 顶栏会话标签右上角有 **×**，点它直接关闭该标签并断开连接（与「断开」按钮同效）；点标签体仍是切换。
- 侧栏自带内置「本机」分组（排最前，不可删除），本机终端会话默认都落在里面；旧数据升级后自动迁移。
- 顶栏「本机」开一个本地 shell 标签页（PowerShell / 命令提示符 / WSL bash），用于看本机环境。本机终端走 ConPTY（真控制台，有回显、行编辑、正确尺寸），不走 ssh 也不参与 ZMODEM 与密码记忆；每种 shell 只固定一条会话，重复点是重开不是堆条目，不要了右键删掉。
- **跳板机**：侧栏「跳板」按钮管理多台跳板（名称/主机/端口/用户名/可选密码，密码同样走 DPAPI）。会话编辑里选「跳板机」+「跳板方式」：
  - **二跳**（默认）：在跳板上再 `ssh` 一次，用**跳板上的密钥**认目标机 —— 适合 chinatraveljoy 这类只认跳板密钥的服务器。目标机密码在终端里输一次会被记住；内层用 `StrictHostKeyChecking=no`（跳板上的 OpenSSH 可能很老，不认 accept-new）。
  - **转发**：`-J` 隧道，用**本机密钥**认目标机，跳板只转发流量。两跳密码不同时按提示里的主机名分发（askpass map），不会串。
  - 侧栏副标题会显示 `⇢ 跳板名`。删跳板会清掉引用它的会话的跳板设置。已知限制：二跳时若跳板本身要密码且没存，提示会被当成目标机密码处理 —— 跳板建议免密或存好密码。
- 主机密钥变了（那台机器重装系统 / 换了同 IP 的机器）时，ssh 会拒绝连接 —— 这是防中间人的正确行为，但 dockterm 会识别那段 `REMOTE HOST IDENTIFICATION HAS CHANGED` 警告，弹窗告诉你原因，并提供「清除旧记录并重连」（背后是 `ssh-keygen -R [host]:port`，只动这一条记录，然后自动重连、按新密钥重新记录）。不确定是不是同一台机器就点取消，先核对指纹。
- 回滚行数在「设置 → 回滚行数」里选（1000 / 5000 默认 / 20000 / 50000 / 100000），改完立即作效（已开的标签页也会跟着变），存进 `settings.scrollback`。实测（100 列、每行含中文，dockterm 工作集增量）：1000 行 +6MB、5000 行 +14MB、20000 行 +47MB、50000 行 +104MB、100000 行 +223MB —— 约 2.2KB/行，**每个标签页各算一份**，十几个标签页开 10 万行就是 2GB 量级，代码里上限卡在 20 万行。
- 连接时会把终端尺寸同步给远端（会话选项「连接时同步终端尺寸」，默认开）：实际是在远端起 shell 前跑一次 `stty rows R cols C`。不修的话 `ssh.exe` 在管道上问不到尺寸，远端 pty 是 0x0，zsh 只能按 terminfo 的 80 列算换行，**长自动建议（zsh-autosuggestions）会被甩到行尾**；容器里的 pty 尺寸是从外层继承的，所以这一条也一并治好了 `docker exec` 进去后的同样错位。已知代价：拖窗口、改字号后这个值会过期（管道传输下 `resize()` 传不到远端），**点「重连」就会按当前真实网格重新同步**。要实时 resize 得换传输层（ConPTY 毁 ZMODEM，或内置 SSH 客户端）。
- 终端里 `Ctrl+V` / `Ctrl+Shift+V` 粘贴系统剪贴板（右键粘贴同一路径）；`Ctrl+C` 在有选中时复制、无选中时仍是中断信号。粘贴走 xterm 的 bracketed paste：远端 shell（zsh/bash）开了该模式时，多行内容整段插入命令行、**不逐行执行**，按回车才跑；没开该模式的 shell（如 PowerShell）行为同普通粘贴。
- 终端字号：`Ctrl` + 鼠标滚轮，或 `Ctrl` + `=` / `-`，`Ctrl` + `0` 回到 14px。范围 10–28px，全局生效并写回设置（与设置里的「字号」同一个值）；普通滚轮仍然只滚回滚历史，不会误触缩放。

## 目录

```
src/            Electron 主进程
  main.js         IPC、会话、密码提示识别、本机 HTTP API
  pty.js          WinPTY（通过 koffi 调 ConPTY）
  vault.js        DPAPI 加解密密码
  prompt.js       识别 password:/[sudo] password 提示
  zmodem-feed.js  ZMODEM 收发
  updater.js      检查 GitHub Release、下载校验 sha256、生成换文件脚本
  pty-host.js     子进程宿主：本机终端用 spawnPty(ConPTY)，ssh 会话用 spawnPipes(管道)
renderer/       界面（xterm.js）；app.js 是源码，bundle.js 是构建产物
src/*-check.js  在 Windows 上跑的手工自检脚本（`update-check.js` 走真实 GitHub Release；`size-check.js` 看子进程能不能读到终端尺寸；`zmodem-bytes-check.js` 对比管道与 ConPTY 的字节保真；`local-shell-check.js` 验本机 shell 能不能交互；`pass-gate-check.js` 完整走密码闸门验证链并打印每步错误码（域机误判排障用）；`tty-size-check.js` 实测远端 pty 尺寸；`autosuggest-why.js` 对照四种传输下 zsh 的渲染策略；`echo-why.js` 拆尺寸与 ECHO 谁是因）
DOCKTERM_DUMP=<文件>  启动时把远端发来的原始字节流落盘，排查渲染/转义序列类问题用
```

## 自动更新

顶栏「更新」按钮 → 检查 GitHub Release（`latest`）→ 有新版就弹窗，用户自己选：

- **下载并更新** — 下到临时目录，按 GitHub API 给的 `sha256` digest 校验，再用 Windows 自带的 `tar.exe` 解压（实测 123MB/266 文件 4 秒；之前的 `Expand-Archive` 要 13 秒，且它的 stdout 没人消费，管道填满会把子进程永久挂住 —— 表现就是一直卡在「校验并解压中」；没有 tar.exe 时才退回 PowerShell，并且两条路都有 300 秒超时和明确报错）；按钮变「重启完成更新」，程序退出后由一个临时 cmd 脚本等进程结束、`robocopy` 覆盖安装目录并重新打开（绿色版 exe 会锁住自己的文件，只能这么做）。
- **发布页** — 打开浏览器看 Release 说明。
- **稍后** — 什么都不做。

启动 6 秒后静默检查一次，有新版才提醒；设置里「启动时自动检查更新」可以关掉。只请求 `api.github.com` / `github.com` / `*.githubusercontent.com`，且强制 https；校验不过的包直接删掉。

临时目录 `%TEMP%\dockterm-update\` 里如果有文件被杀软或残留句柄扣住，Windows 删它会报 `EBUSY`（rmSync 的 `force` 只容得下 ENOENT）—— 遇到这种情况会自动换到 `dockterm-update\run-xxxx\` 继续，不会把更新堵死；换文件脚本跑完后会 `rmdir /s /q` 掉本次目录，不会每升一次级在临时目录里堆 123MB。

源码运行（`electron .`）时只提示不替换，请 `git pull`。

## 发布新版本

```bat
node pack.js --full --zip
git commit -am "release 0.2.0" && git tag v0.2.0 && git push origin main v0.2.0
gh release create v0.2.0 dist\dockterm-win-x64.zip --generate-notes
```

`dist\dockterm-win-x64.zip` 就是「检查更新」下载的包（`release/` 和 `dist/` 都在 .gitignore 里）。版本号要比上一个 tag 高，已经装了旧版的用户下次启动就会被提醒。仓库地址可用环境变量 `DOCKTERM_REPO` 改（fork 时用）。

## 测试

```bat
npm test
node src/update-check.js
```

纯逻辑单测（`prompt.js`、`zmodem-feed.js`、`updater.js`），跨平台可跑。涉及 ConPTY / DPAPI / ssh 的部分用 `node src/pty-check.js`、`node src/vault-check.js` 等在 Windows 上单独验证。

## License

MIT
