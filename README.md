# Vibe Req

面向产品经理的本地需求管理工作台：需求看板、需求池、季度 OKR、完整编辑与状态流转，以及基于会话上下文的飞书机器人采集。

## 本地运行

需要 Node.js 22.13 或更高版本。

```bash
git clone https://github.com/100656cyx/vibe-req.git
cd vibe-req
npm install
npm run dev
```

打开 `http://localhost:3001`。需求默认保存在浏览器 `localStorage`，设置页可导出 JSON 备份。

## 接入飞书机器人

1. 在飞书开放平台创建企业自建应用，启用机器人与 `im.message.receive_v1` 消息事件，并完成所需消息权限审批。
2. 安装并登录飞书官方 CLI：

   ```bash
   npm install -g @larksuite/cli
   lark-cli auth login
   ```

3. 复制 `.env.example` 为 `.env`。如需大模型解析，只在本地填写兼容 OpenAI API 的模型配置；不要提交 `.env`。
4. 分别运行网页与消息桥：

   ```bash
   npm run dev
   npm run feishu
   ```

群聊中 @机器人或私聊发送“新增需求”。消息桥会优先读取回复链/话题上下文，否则读取最近的群聊消息；只采用用户消息，并在旧需求指令或 30 分钟会话间隔处截断。模型输出还会做关键词锚定校验，无法确认时会追问，不会把无关聊天写进看板。

## 数据与安全

- 需求数据留在当前浏览器；飞书桥的临时收件箱也被 Git 忽略。
- API 密钥只存放在本机 `.env`，仓库只提供空白示例。
- 公开仓库不会包含个人飞书消息、授权信息或模型密钥。

## 常用命令

```bash
npm run build
npm run lint
npm run feishu
```

## License

MIT
