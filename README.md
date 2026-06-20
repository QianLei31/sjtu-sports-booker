# SJTU sports booking helper

这个小工具用 Playwright 打开正常浏览器，在上海交通大学体育场馆预约平台按配置选择项目、日期、时段和场地。登录凭据只保存在本地 `.auth` 忽略目录或环境变量中；验证码仍需要人工确认。默认 `dryRun`，先截图验证流程，再改成正式提交。

定时模式会保留一个不刷新的主抢单页面，同时启动一个独立观察浏览器和放号 API 探测。任一探测先看到目标日期后，观察浏览器立即退出，主浏览器刷新并完成选格、条款确认和下单。观察浏览器的刷新不会影响主页面里已经预热的 Vue 状态。

## 安装

```powershell
npm install
npx playwright install chromium
```

## 第一次登录

```powershell
npm run login
```

浏览器打开后，用正常方式完成“校内人员登录”。脚本检测到登录成功会自动保存登录态到 `.auth/sjtu-sports-profile`，并把必要的浏览器 storage 保存到 `.auth/sjtu-sports-storage.json`，以后每天的预约任务都会复用它。只有学校登录态过期时，才需要重新运行一次 `npm run login`。

如果想自动填写账号密码，可以把本地凭据放到 `.auth/sjtu-login.json`：

```json
{
  "username": "your-jaccount",
  "password": "your-password"
}
```

然后运行：

```powershell
npm run login:auto
```

脚本会先尝试复用已保存登录态；如果需要重新登录，会自动填写账号密码。若页面出现验证码，脚本会停在登录页等待你手动完成验证码和提交，成功后自动保存新的登录态。也可以不写凭据文件，改用环境变量 `SJTU_USERNAME` 和 `SJTU_PASSWORD`。

## 本地验证码测试

项目里有一个只用于本地测试的 dummy 验证码脚本：

- `scripts/dummy-captcha.user.js`: 保留验证码脚本里的关键变量名和函数名，生成随机验证码文本
- `public/mock-jaccount.html`: 本地 mock 登录页，用来验证 dummy 填写流程

运行 GUI 后打开：

```text
http://127.0.0.1:4317/mock-jaccount.html
```

这个 dummy 只会在本地页面设置了 `window.__SJTU_DUMMY_CAPTCHA__ = true` 时运行，不会在真实 jAccount 页面上启用。

## 配置

编辑 `config.json`：

- `sportName`: 一般填 `羽毛球`，如果要主馆可填 `羽毛球（主馆）`
- `campusName`: 校区，默认 `闵行校区`
- `venueName`: 指定场馆名称；不指定就留空
- `dateText`: 页面上显示的具体日期文本；不确定就留空，脚本会按 `dateOffsetDays` 尝试匹配
- `dateOffsetDays`: 预约几天后的场地；交大一般中午 12 点放 7 天后的场，默认 `7`
- `preloadBeforeRelease`: 默认 `true`，会提前进入对应场馆详情页，在详情页等到 `releaseTime`
- `refreshAtRelease`: 默认 `true`，到 12 点后刷新详情页
- `releaseApiPollEnabled`: 默认 `true`，提前少量时间轮询官网放号接口
- `releaseExactPageProbeEnabled`: 默认 `true`，启用独立观察浏览器；它只负责快速刷新和发现目标日期
- `releaseObserverReloadIntervalMs`: 观察浏览器两次刷新之间的等待，默认 `80` 毫秒
- `releaseObserverTimeoutMs`: 观察浏览器等待放号的最长时间，默认 `180000` 毫秒
- `dateAppearWaitMs`: 放场后等待目标日期出现的最长时间，默认 `180000` 毫秒；目标日期没出现时会快速刷新并重试，避免网站延迟放场导致直接退出
- `nowDateAppearWaitMs`: 使用 `--now` 立即执行时等待目标日期出现的最长时间，默认 `10000` 毫秒
- `datePollIntervalMs`: 日期检查间隔，默认 `30` 毫秒
- `dateRefreshIntervalMs`: 等日期期间刷新详情页的间隔，默认 `250` 毫秒
- `postDateClickDelayMs`: 点日期后等待场地格刷新的时间，默认 `0`
- `seatScanAttempts`: 每次抢场最多扫格次数，默认 `25`
- `seatScanDelayMs`: 没扫到时两次扫描之间的间隔，默认 `60` 毫秒；一次扫描会在页面内按时段优先级检查所有目标格
- `initialNoSelectableRetryMs`: 刚放场后如果目标时段全灰或仍在加载，继续刷新并重试的初始窗口，默认 `15000` 毫秒；刷新后必须重新选回目标日期才会扫格，避免座位数据未完全热加载导致过早退出
- `afterSeatClickDelayMs`: 选中格子后进入下单步骤前的短等待，默认 `0` 毫秒
- `submitStepDelayMs`: 下单步骤间的短等待，默认 `0` 毫秒；弹窗/订单页出现会提前继续
- `submitStateWaitMs`: 等“预订须知”弹窗或订单页出现的上限，默认 `900` 毫秒
- `postSubmitConfirmMs`: 点“提交订单”后等待待支付/订单状态或服务器拒绝提示的最长时间，默认 `25000` 毫秒；高峰期服务器可能十几秒后才创建订单
- `unknownSubmitGraceMs`: 已发出下单请求但响应未到时额外保留当前选择的时间，默认 `5000` 毫秒
- `orderReconcileEnabled`: 默认 `true`；提交后同时查询“我的订单”，即使 `ConfirmOrder` 响应延迟或被浏览器取消，也能按日期、项目、场馆、场地和时段确认真实结果
- `orderReconcilePollMs`: 提交后查询“我的订单”的间隔，默认 `1000` 毫秒
- `bookingSubmitAttempts`: 大于 `0` 时限制尝试格子数；默认 `0` 表示持续尝试未测格子，直到无格可选
- `bookingSubmitSafetyLimit`: `bookingSubmitAttempts` 为 `0` 时的防死循环上限，默认 `100`
- `sameSelectionSubmitRetries`: 对“非法请求”等瞬时响应重试同一个格子的次数，默认 `2`
- `submitPrerequisiteWaitMs`: 点击一次“立即下单”后等待官网条款接口 `/venue/moreSetting/getOne` 和条款弹窗完成的上限，默认 `2500` 毫秒；不会在高峰期重复点击下单按钮
- `agreementClickDelayMs`: 条款勾选后等待官网状态稳定的时间，默认 `50` 毫秒
- `postSubmitSettleMs`: 最后提交订单后的收尾等待，默认 `1000` 毫秒
- `captureLiveScreenshots`: 默认 `false`，正式抢场时不在关键路径截图；dry-run 仍会截图
- `autoRefreshLoginBeforeBooking`: 默认 `true`，预约脚本启动后如果发现已经登出，会自动点登录并填写本地凭据；如果页面要求验证码，会保存截图并明确失败，不会继续抢场
- `autoLoginWaitMs`: 自动填写账号密码后等待登录完成的时间，默认 `15000`
- `timeSlotTexts`: 想抢的时间段优先级列表，比如 `19:00-20:00`、`20:00-21:00`、`21:00-22:00`；页面上实际会按 `19:00`、`20:00`、`21:00` 的时间行找第一个可选场地格
- `timeSlotText`: 单个时段配置，保留用于兼容旧配置
- `courtText`: 指定场地号，比如 `场地3`；不指定就留空，脚本会按场地 1 到 12 的顺序找第一个可选格
- `extraClickTexts`: 如果页面还要点“下一步”等文字，把文字按顺序放进去
- `dryRun`: 先保持 `true`，确认截图没问题后改成 `false` 或运行时加 `--live`

## 手动测试

最简单的启动方式是在项目根目录双击：

```text
start-gui.cmd
```

它会自动检查 GUI 是否已经在 `4317` 端口运行；已经运行就直接打开页面，没运行就后台启动后再打开 `http://127.0.0.1:4317/`。如果第一次运行还没有 `node_modules`，它会先执行一次 `npm install`。

如果想用独立桌面窗口，不显示浏览器地址栏，可以双击：

```text
start-desktop.cmd
```

它会打开 Electron 桌面壳，里面仍然复用同一套本地 GUI 和配置。也可以用命令行启动：

```powershell
npm run desktop
```

也可以打开本地 GUI：

```powershell
npm run gui
```

然后访问 `http://127.0.0.1:4317`。GUI 里可以选择项目、校区、指定场馆或任意场馆，并直接保存配置、登录、dry-run、正式下单或注册每日任务。右侧“每日任务”的“任务启动时间”决定 Windows 计划任务几点启动；左侧“放场时间”决定脚本进入页面后等到几点开始抢。每次点击“注册每日任务”都会新增一个独立任务，并把项目、场馆、时段等任务专属选择保存到 `tasks/*.json`。运行速度、登录检查和失败处理等公共参数始终从当前 `config.json` 读取，因此旧任务也会自动获得后续修复。右侧“已有任务”可以刷新、启用、禁用、单独删除或删除全部。

```powershell
npm run book -- --dry-run --now
```

截图会保存在 `output/screenshots`。如果流程正确，再正式跑：

```powershell
npm run book -- --live --now
```

## 每天定时

注册 Windows 任务计划，默认每天 `11:55:00` 启动脚本。GUI 注册任务时会使用“任务启动时间”，并为每个任务生成独立浏览器 profile。任务允许电池供电、会尝试唤醒电脑，并带有登录后 15 分钟内补跑的触发器。普通用户权限创建的任务仍要求 Windows 用户已经登录；锁屏不影响，但注销或尚未登录时不能在放号前启动。要在未登录时运行，需要用管理员权限或保存 Windows 账户凭据重新注册后台任务。

多个项目任务可以在相近时间同时触发，工具本身不会禁止同账号的重叠时段；最终是否允许由官网订单接口决定。共享登录态文件采用跨进程锁和原子写入，避免多个任务同时保存时写坏 JSON。如果直接用命令行则仍使用脚本默认值，或手动传 `-At`、`-ConfigPath`。

```powershell
npm run schedule
npm run schedule -- -At 11:55:00
npm run schedule -- -TaskName "SJTU Booking 1" -At 11:55:00 -ConfigPath "tasks/my-task.json"
```

取消定时：

```powershell
npm run unschedule
```

也可以在 GUI 的“已有任务”里管理：`禁用` 会临时停掉任务但保留配置，`启用` 会恢复，`删除` 会从 Windows 计划任务里移除；`删除全部任务` 会移除这个工具创建的所有任务和对应配置快照。

每次下单都按对应的 Playwright Request 对象关联官网 `ConfirmOrder` 响应。只有 `code=0` 或明确的订单/支付页面才算成功；明确“已被预定”才会跳过格子；结果未知时会保留当前选择并停止，避免因误判而重复下单。

下单默认走官网完整的“立即下单 -> 获取条款 -> 勾选条款 -> 提交订单”流程。`directConfirmOrder` 默认关闭，因为直接调用 Vue 的 `agreeTerms()` 会跳过官网条款接口，实际会被服务器判为“非法请求”。开发诊断可运行 `npm run book -- --live --now --diagnostic-submit`，它会走完整 UI 流程但在本地拦截最终 `ConfirmOrder`，不会产生真实订单；追加 `--diagnostic-reject-first` 会模拟第一个场地被抢，用于验证自动切换下一个格子的完整流程。

场地被抢后，右侧已选场地侧栏会保留，条款弹窗则可能短暂保留后自动关闭。脚本会先确保旧格不再选中，再直接点击下一个可选格；若原条款弹窗仍可操作，就立刻复用它提交，否则马上重新点击“立即下单”，不会等待弹窗消失，也不会刷新场馆页。不能在旧格仍选中时直接点击新格，否则官网会同时选中两个场地。

正式启用前建议先 dry run 一次，并确认学校预约规则允许这类自动化。验证码自动识别不在当前实现中，若 jAccount 要求验证码，任务会截图并明确失败。
