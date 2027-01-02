<p align="center">
  <img src="assets/readme/favicon.svg" alt="Genesis 图标" width="52" height="52" align="middle">&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/wordmark-dark.svg">
    <img src="assets/readme/wordmark-light.svg" alt="Genesis EDD" width="390" align="middle">
  </picture>
</p>

<h1 align="center">评测驱动开发框架<br>让 agent 证明自己改对了</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square" alt="许可证：Apache-2.0"></a>
  <a href="https://github.com/GenesisAgentInfra/genesis-edd/stargazers"><img src="https://img.shields.io/github/stars/GenesisAgentInfra/genesis-edd?style=flat-square" alt="GitHub stars"></a>
  <a href="https://github.com/GenesisAgentInfra/genesis-edd/actions/workflows/test.yml"><img src="https://github.com/GenesisAgentInfra/genesis-edd/actions/workflows/test.yml/badge.svg?branch=main" alt="测试状态"></a>
  <a href="https://usegenesis.vercel.app"><img src="https://img.shields.io/badge/Website-usegenesis.vercel.app-111111?style=flat-square" alt="Genesis EDD 官网"></a>
  <a href="https://discord.gg/gvMxA4X7bv"><img src="https://img.shields.io/badge/Discord-Join-5865F2?style=flat-square&amp;logo=discord&amp;logoColor=white" alt="加入 Genesis Discord"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/result-dark.svg">
    <img src="assets/readme/result-light.svg" width="860" alt="Reportbot 的两个评测，在修复前后各跑一次。提交被拒绝（HTTP 503），不应有成功通知：修复前失败，发出 1 条；修复后通过，发出 0 条。提交被接受（HTTP 201），应有一条成功通知：修复前通过，发出 1 条；修复后通过，发出 1 条。">
  </picture>
</p>

Genesis EDD 是一个开源的**规格驱动开发**（spec-driven development）插件，用在 Claude Code 和 Codex 里。你描述一个功能应该怎么表现，编码 agent 先把它写成验收测试，再去动代码。同一批测试在改动前后各跑一次，哪些修好了、哪些没被改坏，你都看得到。

上面的结果来自一个小示例项目 Reportbot。它原来有个毛病：报告服务已经拒绝了提交，它还是通知团队“报告已提交”。修复要去掉这条错误通知，同时保留提交成功后大家该收到的那一条。

一个从不提交任何东西的机器人也会发出零条通知，看上去同样是通过。所以检查读的是服务自己的提交和通知记录，Genesis 会把这种情况记为 `unknown`。[查看示例和它的运行记录](skills/write-eval/examples/reportbot/README.md#what-ran)。

## 快速开始

### 1. 安装

需要 Node.js 22.20.0 或更高版本。

**Windows（Cloud 客户端）：** 在 PowerShell 中确认能调用 Git、Node.js 和 Python 3.10+（`python`、`python3` 或 `py -3`）。选择 `--env instabox` 在云端运行 Linux 任务，本机无需安装 WSL、Bash、Docker 或 Harbor。在同一个 Windows 用户下执行 `genesis-edd cloud login`，再用 `genesis-edd cloud status` 检查。Windows 用当前用户的 DPAPI 加密 Cloud 登录凭证，不会沿用 WSL 的登录状态。需要调用模型时，由编码助手用 `--model-source prompt` 启动你已授权的评测。在本机遮罩弹窗里输入一次密钥即可，不必复制长命令或设置临时变量。取消输入或无法弹窗时，评测不会启动。也可明确选择已配置的 `environment` 来源。Windows 客户端不保存模型密钥。

如果希望自己启动评测，可以让编码助手用 `run prepare-launch` 生成[一次性启动入口](skills/run-eval/SKILL.md)。在自己的终端核对场景和模型地址后再确认，密钥只在本机遮罩弹窗中输入。生成入口不会上传文件或保存密钥，入口 30 分钟内有效。

授权时确认场景、尝试次数和循环范围，无需猜测美元费用。`--max-cost` 只在一轮运行后依据已上报费用决定是否停止后续循环，不是硬限额。正式 Cloud 评测中断后，用 `genesis-edd run reconcile NAME --run ID` 核对已有任务，命令不会重新提交。即使丢失任务编号，支持自动对账的服务端也能按本地保存的请求记录查询。对有断点记录的直接评测，用 `genesis-edd run resume NAME --run ID --plan` 查看可恢复结果和剩余提交。已完成的尝试会重新校验，不再调用模型；新提交需按剩余范围授权。Cloud Check 中断后，用 `--plan-upload` 重新预览，已找回的任务不重复占用启动额度。

在 Claude Code 的会话里输入下面两行，然后新开一个会话。

```text
/plugin marketplace add GenesisAgentInfra/genesis-edd
/plugin install genesis-edd@genesis-edd
```

用 Codex 的话，在终端里运行下面两行，然后新开一个会话。

```sh
codex plugin marketplace add GenesisAgentInfra/genesis-edd
codex plugin add genesis-edd@genesis-edd
```

第一次使用时，插件会安装它锁定版本的 npm 依赖，Codex 版把依赖和安装记录保存在 `~/.cache/genesis-edd/installs/`，首次运行后钩子指纹保持不变。如果 Codex 提示需要审核，可以在命令行用 `/hooks` 查看并决定是否信任。如果你的 agent 不支持插件，可以[从源码目录安装](guide/setup.md#install-into-one-project-from-a-checkout)。

第一次使用时还会安装 [Genesis Map](https://github.com/GenesisAgentInfra/genesis)，这是一个独立的工具，用来梳理项目的业务流程，装好后 agent 会告诉你。它需要 [uv](https://docs.astral.sh/uv/getting-started/installation/)，而且是可选的：安装失败，或者你用 `GENESIS_EDD_SKIP_MAP=1` 跳过，Genesis EDD 都照常工作。Setup 文档写了[它装了什么、装在哪、怎么卸载](guide/setup.md#genesis-map)。

### 2. 描述任务

开启插件的提示词钩子后，直接描述目标即可，项目里无需预先放置 `AGENTS.md`。也可以把需求文本通过标准输入交给 `genesis-edd workflow route --stdin`，查看建议流程。识别流程不会自动授权上传、执行或付费。

| 你可以这样说 | 建议流程 |
| --- | --- |
| 从零做个小工具，先定验收用例，给我看实现前后的测试结果。 | 开发并验证 |
| 修好这个问题，给我看修复前后的验证结果。 | 开发并验证 |
| 上线前评估一下当前表现，给我看证据，先不要改代码。 | [只评估](skills/evaluate-only/SKILL.md) |
| 现有测试缺少依赖服务，补齐后按原判定标准跑一遍。 | [只补模拟服务](skills/twin-only/SKILL.md) |

在空目录选择直接路径时，agent 会把本地 `git init` 和测试方案一起交给你确认。无需暂存文件、创建首次提交或连接远程仓库。CLI 会记录前后两轮测试结果，供你查看并决定是否验收。

对已绑定 Twin、带有记录器的 Harbor 任务，用 `genesis-edd cloud pack --mode eval --task <目录> --twin-sidecar` 离线打包。对于每行接收一条 JSON 的命令行应用，打包器可以从符合要求的根目录 Dockerfile 读取启动命令。兼容调整只发生在临时副本中。

打开你的项目，告诉 agent 一个想改的行为和一个想保留的行为。拿 Reportbot 来说：

```text
报告提交失败时，任何人都不应该收到成功通知。
提交成功时，团队仍然应该正好收到一条。
先为这两种情况写出规格和验收场景，再改代码。
```

agent 会在 `openspec/changes/` 下写一份 [OpenSpec](https://github.com/Fission-AI/OpenSpec) 变更。继续之前，它会发给你一条消息，里面有：

- 它猜出来、会影响结果的规则，每条都注明出处和建议的答案
- 它打算测试的场景
- 它推荐走哪条路径，以及原因

你回复一次，确认或纠正，CLI 会记下你的原话。这一步只需要插件。

### 3. 检查改动

agent 会从两条路径里推荐一条，由你来选。

| | 直接路径 | 评测路径 |
| --- | --- | --- |
| 适合 | 审阅者读得懂的小型确定性改动：规则、格式、错误处理 | 依赖外部环境或模型的行为，以及很多人长期改动的代码 |
| 靠什么检查 | 项目自己的测试，由 CLI 运行 | 用一条完整的 happy path 验证首版候选或比较已有项目改动前后的结果 |
| 你需要 | Git，以及一条能输出 JUnit XML 报告的测试命令 | Git。本地运行用 Docker 和 [Harbor](https://docs.harborframework.com)，云端运行先用 `genesis-edd cloud login` 登录 GitHub |

走直接路径时，agent 实现改动，CLI 运行计划里列出的测试，然后由你接受或拒绝。测试在你的机器上运行，没有容器隔离，也没有网络隔离。

**在本地准备评测。** 导出 Spec 并选择评测路径后，在编写评测或分发 A/B 任务前使用 [prepare 技能](skills/prepare/SKILL.md)。即使静态检测已完整，宿主 Coding Agent 也要结合 `genesis-edd inspect <change> --repo <app>` 和代码复核入口，提出有依据的运行方案。手动接入可用 `genesis-edd prepare <change> --repo <app> --dry-run` 预览 Node.js 或 Python 配置，不执行脚本。[如何声明运行契约，包括从零开发的项目](skills/agent-spec/references/prepare.md)。

**写第一个评测包前，先检查应用能否运行。** 对于收发 JSON 的 Node、Python 或 Dockerfile 产物（命令行应用或 HTTP 服务），经你同意后，可以运行 `genesis-edd run verify <change> --repo <app> --env instabox --authorize-upload --input .genesis/inputs/probe.json`（本地执行时把两个云端选项换成 `--env docker`），用一条安全的模拟请求检查安装、构建、启动和 JSON 往返，不判断业务对错。需要外部服务时，用 `genesis-edd catalog slack` 离线查看服务能力，在 `prepare` 时加 `--service slack`，验证和评测就会使用同一套替身。`ready` 只表示服务已就绪，`observed` 才表示收到了请求。暂不支持的服务可用 `run verify <change> --defer needs-standins` 明确延期。新项目可用 `prepare <change> --harness` 只生成启动配置，不等应用写完。编写评测包用的是随工具分发的替身配置，不需要云账号。用 `prepare <change> --refresh --dry-run` 可以预览启动配置的更新。

**用业务模拟数据验证启动。** 需要读取订单、页面等记录时，在 `run verify` 的 `--input` 或 `--proposal` 后加上 `--probe-seeds .genesis/inputs/records.json`。云端先用 `--env cloud --plan-upload` 预览文件、记录条数和摘要。获得授权后，把 `--plan-upload` 换成 `--approved-plan <plan.digest> --authorize-upload`。数据只用于这次启动验证。[查看 JSON 格式和示例](skills/agent-spec/references/prepare.md#synthetic-probe-data)。

**不初始化 EDD 也能接入。** 使用 `genesis-edd intake request.json --repo <父目录>` 解析运行配置，默认不写文件、不启动应用。参见[请求格式和本地 Docker 运行方式](skills/agent-spec/references/prepare.md#run-a-standalone-request)。只有显式启用[托管 Agent](skills/agent-spec/references/prepare.md#optional-managed-agent) 才会请求配置的模型端点。

**同一个改动只需选择一次环境。** `--env instabox`（别名 `cloud`）选择[云端运行服务](skills/run-eval/references/runs.md#instabox)。首次运行前执行 `genesis-edd cloud login`，按照终端提示在 GitHub 确认设备码。新版插件登录 Genesis Cloud 后有效期为 7 天，不自动续期。升级前的会话仍按原时间过期，重新登录即可获得 7 天有效期。用 `genesis-edd cloud status` 查看本机会话，`genesis-edd cloud logout` 删除本机凭证。`--env docker` 切换到本地，需要启动 Docker 并用 `uv tool install harbor==0.27.0` 安装 Harbor。`prepare <change>`、`eval environment`、`run verify`、`eval check` 和 `run start` 可以保存选择。`workflow status --env` 只预览，不改选择。云端失败不会自动改用本地。

**每次上传需单独授权。** 核对文件后，云端 `run verify` 和 `eval check` 都要加 `--authorize-upload`。例如，选好云端后用 `genesis-edd eval check <change> --authorize-upload` 验证评测包。本地证明不能替代云端证明。继承云端选择的 `run start` 也需要 `--authorize-upload`；显式执行 `run start <change> --env instabox` 仍表示授权本次上传。尚未选择环境时，`run start` 只列出选项，不启动评测。

**新项目。** Spec 确认后，宿主同时派发两个独立会话。A 实现首版代码，B 在隔离的工作区按同一份 Spec 编写并验证评测包。候选和封存的评测包都就绪后，B 按你选的环境运行。首轮通过就进入人工验收，确认的业务失败交给 A 修复。[并行工作流](skills/agent-spec/SKILL.md#dispatching-a-new-projects-eval-path)

**已有改动。** 需要比较基线时，在同一个会话里继续：

```text
为确认过的规格编写评测，并用已知结果验证这些评测。
在当前代码上跑一遍，记录基线。然后实现修复，再跑一遍同样的评测。
最多跑五次，然后告诉我有哪些变化。
```

一个上下文全新的审阅者会写出反例，检查必须拒绝这些反例。循环开始前，你会看到每个预期结果和它的检查、审阅者的结论、尝试次数和预算，循环等你确认后才开始。

循环运行期间，规格、检查、基线和计划都保持不变。其中任何一项变了，循环就会结束并告诉你原因。改动前后的报告在 `.genesis/edd/<change>/reports/` 里。

Genesis EDD 也可以[从一个已经有改动的分支开始](guide/how-it-works.md#work-already-in-progress)。

## 技能

| 技能 | 做什么 |
| --- | --- |
| [edd-entry](skills/edd-entry/SKILL.md) | 根据自然语言需求选择流程。 |
| [evaluate-only](skills/evaluate-only/SKILL.md) | 评估现有应用并报告证据，保留应用代码。 |
| [twin-only](skills/twin-only/SKILL.md) | 为已有 Harbor 任务补齐模拟服务，保留原始判定程序。 |
| [agent-spec](skills/agent-spec/SKILL.md) | 写规格：每条需求和它的出处，加上验收场景。 |
| [prepare](skills/prepare/SKILL.md) | 基于代码和清单提出运行方案，在编写评测前用 Runner 验证启动。 |
| [write-eval](skills/write-eval/SKILL.md) | 编写一条端到端的 happy path，并验证检查能拒绝错误结果。 |
| [run-eval](skills/run-eval/SKILL.md) | 运行首版候选评测、试运行或基线对比，记录可核对的证据。 |
| [loop-and-implement](skills/loop-and-implement/SKILL.md) | 实现改动，或评判已经写好的代码，每次完整运行都出一份报告。 |

每个技能都能单独使用，顺序由 agent 决定。想自己指定的话，在 Claude Code 里用 `/genesis-edd:agent-spec`，在 Codex 里输入 `$` 然后选 `agent-spec`。

编写评测用的是你的编码 agent。如果被测应用本身需要调用模型，write-eval 会先问你用哪家模型、密钥要在本机保留多久。你可以选仅本次、1 小时、24 小时或保留到手动删除。选择保存时使用系统钥匙串。到期立即停用，下次查询或使用时尝试删除。授权[云端模型调用](skills/run-eval/references/runs.md#model-access)后，临时云机在本次运行期间使用密钥。请在本机终端输入，勿把密钥发进聊天。

**自定义模型配置。** 使用兼容 OpenAI 的服务时，编码助手根据应用的变量名设置 `--model-env`，用 `--model-config prompt --plan-upload` 生成预览。你在本机填写公网 HTTPS API 根地址和模型 ID。根地址包含服务商要求的路径，不含 `/chat/completions`。预览取消或超时后可重新打开。你批准后，助手复用预览返回的 `model_args` 和完整摘要。核对地址和模型后，在掩码框输入服务商签发的密钥。地址和模型会记入运行配置，密钥仅用于当次运行。取消任一步都会在上传前停止。[查看完整示例](skills/run-eval/references/runs.md#compatible-model-endpoints)。

## 由你决定的事

- agent 推断出的规则，要你确认后才算数。回答“我不知道”不算确认。
- 运行通过后，接受还是拒绝由你决定，代码也由你来提交。
- 任何会调用模型的运行，Genesis EDD 都会先等你同意。循环到了你确认的预算就停。
- 环境变量（比如模型密钥）只有在你按名字放行后，才会传给评测。
- 评测怎样访问外部服务（真实服务、测试账号、录制的数据或替身），由你确认。缺少这类服务需要的密钥时，运行会停下，等你放行密钥或明确说不带它运行；不带它的运行不能被接受。

指南里有[完整列表](guide/how-it-works.md#your-decisions)。

## 了解更多

下面这些文档目前只有英文。

| 文档 | 内容 |
| --- | --- |
| [How it works](guide/how-it-works.md) | 两条路径和两个档位的细节、一个小改动的完整过程、每个需要你决定的环节 |
| [Setup](guide/setup.md) | Docker 和 Harbor 的选项、与 [Genesis Map](https://github.com/GenesisAgentInfra/genesis) 一起使用、从源码目录安装、更新 |
| [Reference](guide/reference.md) | 所有命令，以及它在你项目里写入的所有文件 |
| [Changelog](CHANGELOG.md) | 每个版本的变化。有些版本会改文件格式，项目里有进行中的工作时，更新前先读一下 |

更新时，在 Claude Code 里运行 `/plugin marketplace update genesis-edd`，Codex 用 `codex plugin marketplace upgrade genesis-edd`，然后新开一个会话。

## 许可证

Apache-2.0。基于 OpenSpec 构建，见[第三方声明](THIRD_PARTY_NOTICES.md)。
