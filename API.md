# dockterm 本机 API

只监听 `127.0.0.1`。地址和 token 在 `%APPDATA%\dockterm\api.json`，每次启动会换端口和 token。所有请求都要带：

```
Authorization: Bearer <token>
Content-Type: application/json
```

接口不返回密码。

## 读取

`GET /v1/state`

返回分组、跳板机（jumps）、会话、快速命令和是否已连接。会话带 jumpId/jumpMode（nested=二跳，proxy=-J 转发）。

## 导入会话

`POST /v1/sessions`

同一 `host + port + username` 已存在时更新，否则新建。用户名留空保存为 `root`。密码留空就是不预填：能用密钥直连就连，要密码的话 dockterm 在终端里等你输一次并记住。

```json
{
  "sessions": [
    { "name": "机房A", "host": "203.0.113.10", "username": "admin", "password": "secret", "group": "NAS", "note": "诊断机" }
  ]
}
```

单条也可以不包 `sessions`。`group` 不存在时会自动创建。`sudoPassword` 只在 sudo 密码和登录密码不同时填写。`jumpId` 填 state 里 jumps 的 id，`jumpMode` 为 `nested`（默认）或 `proxy`。

## 快速命令

`POST /v1/quick-commands`

```json
{ "name": "看磁盘", "text": "df -h" }
```

`POST /v1/sessions/<id>/commands`

```json
{ "name": "进入目录", "text": "cd /var/log" }
```

`text` 一行一条命令。

## 连接

`POST /v1/sessions/<id>/connect`

打开已保存的会话。不会返回终端输出。
