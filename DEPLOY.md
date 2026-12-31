# fnOS 部署（fpk）

## 发版流程

### 线上产物不得带病原则（先读）

**线上（已发布）版本的产物绝不能带用户可见的病**——发现发布后版本有用户可见异常时，正确动作是：**把该版本的 tag 前移（重切）到修复后的提交，触发 CI 重建并覆盖线上同名产物**。版本号本身**不动**：用户拿到的 `vX.Y.Z` 永远指向修复后的代码，不存在「装了带病的 X.Y.Z，得等下一个版本才有救」的窗口。

- 新版本号只在使用者/维护者决定引入新内容节奏时前移，**不用来掩盖上一版的异常**；用「push 一个新版本号」替代重切，等于把带病版本永久留在架上，是错上加错。
- npm 渠道已改为通过 GitHub Actions（`build-npm-pack.yml`）产出离线 `.tgz` 包与 `.sha256` 校验文件随 Release 交付，不再执行在线 `npm publish`。
- 撤回也是同一授权域：Release / tag 的删除、重建，与发布同级处理。

### 授权规则（硬规矩）

**tag / Release 删除与创建，一律以维护者的明确指令为准**——任何工具链、脚本或 AI 协作者不得自行决定发版或撤回。修复与准备停在 main（版本号允许先行），用户确认后才执行 tag 与发布动作。

**离线 npm 包说明**：原 `publish-npm.yml` 已移除，现由 `build-npm-pack.yml` 在打 `v*` tag 或手动 `workflow_dispatch` 时自动打包并校验 `creditdaddy-<version>.tgz` 及 `.sha256`。如未来需恢复在线发布，必须由维护者单独显式下令，不得捆绑在 tag、push、Release 操作里顺手做。

### 标准步骤

1. **bump 版本号**（三处必须一致，CI 会校验）：
   - `package.json`
   - `desktop/package.json`
   - `fnos-packaging/manifest`
2. **归档 CHANGELOG**：把 `[Unreleased]` 内容移到 `## [<新版本>] (<日期>)` 下（GitHub Release notes 从这里提取）。
3. **跑发版前审查**：

       npm run release-check            # 按 package.json 当前版本
       npm run release-check -- 1.2.0   # 显式指定期望版本

   审查项：版本三处一致、JS 语法、单元测试、CHANGELOG 归档、tag 未占用、
   敏感文件、遗留调试代码、npm pack 内容、Desktop/fnOS 打包清单、
   运行时关键文件、TODO 统计、产品线文案覆盖。
   同一脚本也被 CI 的 `Release Check` workflow 调用（手动 dispatch，
   或给 PR 打 `release` 标签触发），本地与 CI 不会漂移。
4. **打 tag 推送**：

       git tag v1.2.0 && git push origin main --tags

   触发 `build-fpk`（4 个 fpk 变体）、`build-desktop-win`（Win/macOS 桌面版）和 `build-npm-pack`（离线 `creditdaddy-<version>.tgz` 与 `.sha256`），
   自动建 GitHub Release 并上传产物 + SHA256。
5. **离线 npm 包核对**：确认 Release 已附带 `creditdaddy-<version>.tgz` 与 `creditdaddy-<version>.tgz.sha256`（本地安装：`npm i -g ./creditdaddy-<version>.tgz`，需 Node.js ≥ 22.5）。不再执行在线 `npm publish`。

## 构建方式

代码推到 GitHub 后，打 tag 触发 Actions（或手动 workflow_dispatch）：

    git tag v0.1.0 && git push origin main --tags

Actions 会在 ubuntu-24.04 / ubuntu-24.04-arm 两个 runner 上分别用官方 fnpack 1.2.1 打包，
产物：

    creditdaddy-<version>-x86.fpk           标签页版
    creditdaddy-<version>-arm.fpk
    CreditDaddy-FnOS-Window-<version>-x86.fpk    窗口版
    CreditDaddy-FnOS-Window-<version>-arm.fpk
    SHA256SUMS-fpk.txt

打 tag 时自动建 Release 并附上产物；手动触发则去 Actions 页面下载 artifact。

## 安装

fnOS 应用中心 → 手动安装 → 选择 fpk。会自动安装依赖应用 nodejs_v24。Release 里每个架构（x86 / arm）有两种包，按习惯选一个：

| 包 | 点桌面图标后 |
|---|---|
| `creditdaddy-<版本>-<架构>.fpk` | 在浏览器**新标签页**打开面板 |
| `CreditDaddy-FnOS-Window-<版本>-<架构>.fpk` | 在飞牛桌面的**窗口**里打开面板 |

两种包是同一个应用（appname 都是 creditdaddy、共用数据目录），想换的话直接覆盖安装另一种即可，账号与密码都保留。
窗口版注意：用 HTTPS 或远程域名访问飞牛时，浏览器会把 http 的窗口当作「混合内容」拦截，这种访问方式请用标签页版。

## 安装后

1. **面板访问密码**：安装向导里设置（至少 8 位、不含空格），存于 <数据目录>/panel_key（0600，不写日志）。
   打开面板时输入它；忘了可以在 fnOS「应用设置」里重设（保存后服务自动重启，并覆盖面板内单独设置的密码）。
   从 0.6.0 及更早版本升级的用户：旧版的密码是随机生成的，升级向导里可以直接设置一个新密码（留空则保留原密码）
2. 桌面出现 CreditDaddy 图标（面板端口 47860）：标签页版在新标签页打开，窗口版在飞牛桌面窗口里打开
3. 数据目录：@appdata/creditdaddy（账号 token 均只存本机）
4. 服务监听 0.0.0.0:47860，所有 /api/* 只认 x-qd-key 请求头（`?key=` 传密已移除，不会进反代访问日志）

## 功能限制

Qoder 国际版的每日 Credits 只下发给携带设备风控身份的请求，风控身份由 Qoder 客户端（Windows / macOS）自带的
runtime-info 生成。NAS 上没有 Qoder 客户端，需要先安装 **设备身份组件**：打开面板的 Qoder 页点「安装设备身份组件」，
或 SSH 执行 `node bin/creditdaddy.js umid install`。它从 npm 官方包 `@qoder-ai/qodercli` 下载（约 30MB，校验 npm 的 sha512 完整性），
取出其中内置的 Linux x64 / arm64 版 UMID 程序存到数据目录的 `qoder-umid/`，装好后 NAS 即可签到 Qoder 国际版。
NAS 算一台独立设备：每天同样只能有一个国际版账号领取（与 Windows 电脑各算各的）。
WorkBuddy / ZCode 账号不受影响（本机导入 / 切换客户端需在装有客户端的电脑上操作；也可以在 NAS 面板里用「浏览器登录」直接添加）。

## 手动运维

fnOS 应用详情页可启停；命令行：

    /var/apps/creditdaddy/cmd/main start|stop|status|restart

日志：<数据目录>/creditdaddy.log

## 10Router 集成

面板「10Router」标签页填 10Router 地址（如 `http://127.0.0.1:20128`，NAS 上的 10Router 用其局域网地址）和虚拟 key，即可看其他供应商的额度卡片（需 10Router 1.2.1+）。
用量同步读的是本机桌面客户端（ZCode / OpenCode / mirasim / MiMo）的数据，NAS 上一般没有这些客户端，请在装有它们的电脑上用桌面版开启同步。

## 从 QoderDaddy 迁移

CreditDaddy（原名 QoderDaddy）的 fpk appname 为 creditdaddy，会作为新应用安装；首次启动自动把 @appdata/qoderdaddy 的账号数据与 panel_key 复制过来。确认无误后卸载旧的 QoderDaddy 应用。

## 升级 / 卸载

- 升级：应用中心覆盖安装新版本 fpk，panel_key 与账号数据保留
- 卸载：卸载不会删除 @appdata/creditdaddy 数据目录，需手动清理
