# Slice 0 合成语音逐句结果

> 由 `scripts/asr-probe/score.cjs` 生成。音频为 macOS `say -v Tingting` 合成，英文发音本身失真，只用于方案之间横向比较。Apple 一栏是 `DictationTranscriber`（系统听写替身）。见 [slice0-probe.md](./slice0-probe.md)。

| 方案                       | 可用句数 | MER（总） | 术语命中 | 性能                                                                          |
| -------------------------- | -------: | --------: | -------: | ----------------------------------------------------------------------------- |
| xasr-offline               |    11/20 |      3.4% |    28/38 | 加载 6333 ms · 峰值内存 372 MiB · 说完到出字中位 514 ms · 16.02s 音频 1014 ms |
| xasr-stream                |     5/20 |      6.8% |    21/38 | 加载 2165 ms · 峰值内存 449 MiB · 说完到出字中位 151 ms · 16.02s 音频 137 ms  |
| sensevoice                 |     4/20 |      8.4% |    14/38 | 加载 1762 ms · 峰值内存 440 MiB · 说完到出字中位 352 ms · 16.02s 音频 739 ms  |
| paraformer                 |     2/20 |     11.8% |     4/38 | 加载 3409 ms · 峰值内存 399 MiB · 说完到出字中位 542 ms · 16.02s 音频 1294 ms |
| Apple DictationTranscriber |     3/20 |     12.5% |     7/38 |                                                                               |

### xasr-offline

| 句    |   MER | 漏/错术语                     | 识别结果                                                                             |
| ----- | ----: | ----------------------------- | ------------------------------------------------------------------------------------ |
| s01 ✗ |  3.4% | tab                           | 帮我看一下 browser manager 切换的时候为什么缩放会变小， 先给结论， 不要改代码。      |
| s02   |  0.0% |                               | 把 agent 面板里的发送按钮挪到右边， 然后跑一下 P N P M type check。                  |
| s03   |  0.0% |                               | 这个 P R 的 C I 挂了， 你去看一下 GitHub Actions 的日志， 找出失败的原因。           |
| s04   |  5.6% |                               | 用 playwright 打开博客源的登录页， 截个图给我看看。                                  |
| s05   |  0.0% |                               | 在 electron 主进程里加一个 set permission request handler， 只允许主窗口使用麦克风。 |
| s06 ✗ |  4.0% | Zustand                       | 帮我写一个 React 组件， 用 sustand 管理状态样式放在单独的 C S S 文件里。             |
| s07   |  0.0% |                               | 把 typescript 的 strict 模式打开， 然后修掉所有新出现的类型错误。                    |
| s08   |  0.0% |                               | 检查一下 I P C 契约有没有重复注册， 顺便看看 preload 暴露了哪些接口。                |
| s09   |  0.0% |                               | 远程 agent 断线以后 P T Y 没有重新 attach， 帮我复现一下这个问题。                   |
| s10 ✗ |  9.5% | Claude Code                   | 给 Cloud code 和 Codex 各开一个会话， 让他们分别审查这次改动。                       |
| s11 ✗ |  4.3% | JSON                          | 这个 M C P 工具返回的森太大了， 帮我在服务端做一下截断。                             |
| s12 ✗ |  5.3% | git rebase                    | 用 J T Rebas 把这三个提交合成一个， 提交信息写中文。                                 |
| s13   |  0.0% |                               | 把 markdown 编辑器换成 Tip tap 以后， 撤销和重做有没有问题？                         |
| s14   |  0.0% |                               | 在 Android 真机上通过 A D B 装一下这个 A P K， 然后打开设置页面。                    |
| s15 ✗ | 12.5% |                               | 帮我查一下数据原理昨天新增的用户数量之用只读查询。                                   |
| s16   |  0.0% |                               | 今天下午先别发版， 等 CI 全绿以后再执行正式发布脚本。                                |
| s17 ✗ |  5.0% | Kokoro                        | 把 cocoro 朗读的默认语速调慢一点， 再试听一下效果。                                  |
| s18   |  0.0% |                               | 这个 A P I 的超时时间太短了， 改成可以在设置里配置                                   |
| s19 ✗ | 17.6% | WebContentsView、bounds、pane | 看一下 web content view 的 bounce 是不是和 pain 的宽度对不上。                       |
| s20 ✗ |  4.3% | PR                            | 帮我整理一份周报， 把这周合并的 P E R 按功能分类列出来。                             |

### xasr-stream

| 句    |   MER | 漏/错术语                     | 识别结果                                                                             |
| ----- | ----: | ----------------------------- | ------------------------------------------------------------------------------------ |
| s01 ✗ |  3.4% | tab                           | 帮我看一下 browser manager 切换 check 的时候为什么缩放会变小， 先给结论， 不要改代码 |
| s02 ✗ |  5.0% | pnpm                          | 把 agent 面板里的发送按钮挪到右边， 然后跑一下 T N P M type check                    |
| s03 ✗ |  4.3% | GitHub Actions                | 这个 P R 的 C I 挂了， 你去看一下 Gitub Actions 的日志， 找出失败的原因              |
| s04 ✗ | 11.1% | Playwright                    | 用 play 打开博客源的登录页， 截个图给我看看                                          |
| s05   |  0.0% |                               | 在 electron 主进程里加一个 set permission request handler 只允许主窗口使用麦克风     |
| s06 ✗ |  4.0% | Zustand                       | 帮我写一个 react 组件， 用 susta 管理状态样式放在单独的 C S S 文件里                 |
| s07 ✗ | 13.6% | strict                        | 把 type script street 模式打开， 然后修掉所有新出现的类型错误                        |
| s08   |  0.0% |                               | 检查一下 I P C 契约有没有重复注册， 顺便看看 preload 暴露了哪些接口                  |
| s09 ✗ |  4.3% | PTY                           | 远程 agent 断线以后， T T Y 没有重新 attach， 帮我复现一下这个问题                   |
| s10 ✗ | 14.3% | Claude Code                   | Declot code 和 codex 各开一个会话， 让他们分别审查这次改动                           |
| s11 ✗ |  4.3% | JSON                          | 这个 M C P 工具返回的声太大了， 帮我在服务端做一下截断                               |
| s12 ✗ |  5.3% | git rebase                    | 用 J T Rebas 把这三个提交合成一个， 提交信息写中文                                   |
| s13 ✗ | 10.0% | Markdown                      | 把 mark 当编辑器换成 tip tap 以后， 撤销和重做有没有问题                             |
| s14   |  0.0% |                               | 在 android 真机上通过 A D B 装一下这个 A P K， 然后打开设置页面                      |
| s15   |  8.3% |                               | 帮我查一下数据原理昨天新增的用户数量， 只用只读查询                                  |
| s16 ✗ | 13.0% | CI                            | 今天下午先别发板， 等 C R E 全滤以后再执行正式发布脚本                               |
| s17 ✗ | 10.0% | Kokoro                        | Fuck Coro 朗读的默认语速调慢一点， 再试听一下效果                                    |
| s18   |  4.8% |                               | 这个 A P I 的超时时间太短了， 改成可以再设置里配置                                   |
| s19 ✗ | 23.5% | WebContentsView、bounds、pane | 看一下 web content view the bounce 是不是和 pain 的宽度对不上                        |
| s20 ✗ |  4.3% | PR                            | 帮我整理一份周报， 把这周合并的 T E R 按功能分类列出来                               |

### sensevoice

| 句    |   MER | 漏/错术语                             | 识别结果                                                                          |
| ----- | ----: | ------------------------------------- | --------------------------------------------------------------------------------- |
| s01 ✗ |  6.9% | BrowserManager、tab                   | 帮我看一下 BROWSSER MANAGER 切换 CHAAP 的时候为什么缩放会变小先给结论不要改代码   |
| s02   |  0.0% |                                       | 把 AGENT 面板里的发送按钮挪到右边然后跑一下 P N P M TYPE CHECK                    |
| s03 ✗ |  8.7% | CI、GitHub Actions                    | 这个 P R的 C R E 挂了你去看一下 JITOP ACTIONS 的日志找出失败的原因                |
| s04 ✗ |  5.6% | Playwright                            | 用 PLAYRIGHT 打开博客园的登录页截个图给我看看                                     |
| s05 ✗ |  9.5% | Electron、setPermissionRequestHandler | 在 ELECTRIN 主进程里加一个 SET PERMISSION REQUEST HANDTLER 只允许主窗口使用麦克风 |
| s06 ✗ |  4.0% | Zustand                               | 帮我写一个 REACT 组件用 SUSTANT 管理状态样式放在单独的 C S S 文件里               |
| s07 ✗ | 13.6% | TypeScript、strict                    | 把 THYPESCRIPT THE STREPT 模式打开然后修掉所有新出现的类型错误                    |
| s08 ✗ |  7.7% | IPC、preload                          | 检查一下 IT C 契约有没有重复注册顺便看看 CREL 暴露了哪些接口                      |
| s09 ✗ |  8.7% | attach                                | 程 AGENT 断线以后 P T Y 没有重新 ATTACCH 帮我复现一下这个问题                     |
| s10 ✗ | 19.0% | Claude Code、Codex                    | 给 CLCO 和 CODUC 各开一个会画让他们分别审查这次改动                               |
| s11 ✗ | 13.0% | JSON                                  | 这个 M C P 工具返回的尺寸太大了帮我在服务端做一下截段                             |
| s12 ✗ |  5.3% | git rebase                            | 用 G TREE BASE 把这三个提交合成一个提交信息写中文                                 |
| s13 ✗ | 10.0% | Markdown、Tiptap                      | 把 MAARK DOWN 编辑器换成 GIPTHP 以后撤销和重做有没有问题                          |
| s14   |  0.0% |                                       | 在 ANDROID 真机上通过 A D B 装一下这个 A P K 然后打开设置页面                     |
| s15 ✗ | 12.5% |                                       | 帮我查一下数据原理昨天新增的用户数量支用只读查询                                  |
| s16 ✗ |  8.7% | CI                                    | 今天下午先别发版等 C 全力以后再执行正式发布脚本                                   |
| s17 ✗ | 10.0% | Kokoro                                | R朗读的默认语速调慢一点再试听一下效果                                             |
| s18   |  0.0% |                                       | 这个 A P I 的超时时间太短了改成可以在设置里配置                                   |
| s19 ✗ | 29.4% | WebContentsView、bounds、pane         | 看一下 WEB COUNTANTS VIEWUN 是不是和配N的宽度对不上                               |
| s20   |  0.0% |                                       | 帮我整理一份周报把这周合并的 P R 按功能分类列出来                                 |

### paraformer

| 句    |   MER | 漏/错术语                             | 识别结果                                                                                           |
| ----- | ----: | ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| s01 ✗ | 10.3% | BrowserManager、tab                   | 帮我看一下 p r o s e e a a e 切换切换的时候为什么缩放会变小先给结论不要改代码                      |
| s02 ✗ | 25.0% | Agent、pnpm、typecheck                | 把 a 面里的发送送按扭挪到右边然后跑一下 t n t m t y p e t e c c                                    |
| s03 ✗ |  8.7% | PR、GitHub Actions                    | 这个 t r 的 c i 挂了你去看一下 g t t o b a n n s 的日志找出失败的原因                              |
| s04 ✗ |  5.6% | Playwright                            | 用 p a y 打开博客园的登录页截个图给我看看                                                          |
| s05 ✗ | 14.3% | Electron、setPermissionRequestHandler | 在 e l c c r r 主进程里加一个 s e t t p e r m i i o o n e e s t h a t l e r 之允许主窗口使用麦克风 |
| s06 ✗ | 12.0% | React、Zustand、CSS                   | 帮我写一个 r x 组件用 s o o s t n n 管理状态样式放在单独的 s 文件里                                |
| s07 ✗ | 13.6% | TypeScript、strict                    | 把 t i p s r r e t t o v s r r e t 模式打开然后修掉所有新出现的类型错误                            |
| s08 ✗ |  7.7% | IPC、preload                          | 检查一下 i 契约有没有重复注册顺便看看 l o o 暴露了哪些接口                                         |
| s09 ✗ | 30.4% | Agent、PTY、attach                    | 远程断线以后 t 后 t y 没有重新 a t 按 h 帮我复现一下这个问题                                       |
| s10 ✗ | 14.3% | Claude Code、Codex                    | 给 c l o d o o 和各开一个会话让他们分别审查这次改动                                                |
| s11 ✗ | 13.0% | MCP、JSON                             | 这个 t 工具返回的尺寸太大了帮我在服务端做一下截断                                                  |
| s12   |  0.0% |                                       | 用 g i t r e b a s e 把这三个提交合成一个提交信息写中文                                            |
| s13 ✗ | 20.0% | Markdown、Tiptap                      | 把编辑器换成换成 g e t a p 以后撤销和重做有没有问题                                                |
| s14 ✗ |  4.5% | Android                               | 在 a n r o y 真机上通过 a d b 装一下这个 a p k 然后打开设置页面                                    |
| s15   |  8.3% |                                       | 帮我查一下数据源理昨天新增的用户数量之用只读查询                                                   |
| s16 ✗ | 17.4% | CI                                    | 今天下午先别发版登权利以后再执行正式发布脚本                                                       |
| s17 ✗ |  5.0% | Kokoro                                | 把八朗读的默认语速调慢一点再试听一下效果                                                           |
| s18 ✗ |  4.8% | API                                   | 这个 a t i 的超时时间太短了改成可以在设置里配置                                                    |
| s19 ✗ | 17.6% | WebContentsView、bounds、pane         | 看一下 w i b c o n t n n t w e l 的 f u u n 是不是和 p a a n 的宽度对不上                          |
| s20 ✗ |  4.3% | PR                                    | 帮我整理一份周报把这周合并的二按功能分类列出来                                                     |

### Apple DictationTranscriber

| 句    |   MER | 漏/错术语                             | 识别结果                                                                     |
| ----- | ----: | ------------------------------------- | ---------------------------------------------------------------------------- |
| s01 ✗ |  6.9% | BrowserManager、tab                   | 帮我看一下there manage切换champ的时候为什么缩放会变小先给结论不要改代码      |
| s02 ✗ |  5.0% | pnpm、typecheck                       | 把agent面板里的发送按钮挪到右边，然后跑一下PMP Mac                           |
| s03 ✗ | 21.7% | CI、GitHub Actions                    | 这个P R the挂了，你去看一下that hop action的日子找出失败的原因               |
| s04 ✗ |  5.6% | Playwright                            | 用play right打开博客园的登录页，截个图给我看看                               |
| s05 ✗ | 14.3% | Electron、setPermissionRequestHandler | 在Electra组进程里加一个set per mention request Handler只允许主窗口使用麦克风 |
| s06 ✗ |  8.0% | React、Zustand                        | 帮我写一个read组件，用Justin管理状态，样式放在单独的CSS文件里                |
| s07 ✗ | 18.2% | TypeScript、strict                    | 把time street to the street模式打开，然后消掉所有新出现的类型错误            |
| s08 ✗ |  3.8% | preload                               | 检查一下IP C契约有没有重复注册，顺便看看cello暴露了哪些接口                  |
| s09 ✗ | 13.0% | Agent、PTY、attach                    | 远程断线以后，PPY没有重新teach帮我复现一下这个问题                           |
| s10 ✗ | 38.1% | Claude Code、Codex                    | Kay cloud could had刻开一个绘画，让他们分别审查这次改动                      |
| s11 ✗ | 21.7% | MCP、JSON                             | 这个NCP工具返回的尺寸太大了，帮我在服务端做一下阶段                          |
| s12 ✗ |  5.3% | git rebase                            | 用get rabbit把这三个提交合成一个提交信息写中文                               |
| s13 ✗ | 10.0% | Markdown、Tiptap                      | 把Marlow编辑器换成C cheap以后撤销和重做有没有问题？                          |
| s14 ✗ | 18.2% | Android、APK                          | 在安卓的真机上，通过ADB装一下这个App，然后打开设置页面                       |
| s15   |  8.3% |                                       | 帮我查一下数据原理，昨天新增的用户数量只用只读查询                           |
| s16 ✗ | 13.0% | CI                                    | 今天下午先别发板登记，全绿以后再执行正式发布脚本                             |
| s17 ✗ |  5.0% | Kokoro                                | 把QQ朗读的默认语速调慢一点，再试听一下效果                                   |
| s18   |  0.0% |                                       | 这个API的超时时间太短了，改成可以在设置里配置                                |
| s19 ✗ | 41.2% | WebContentsView、bounds、pane         | 看一下we count into the found是不适合配音的宽度对不上                        |
| s20   |  0.0% |                                       | 帮我整理一份周报，把这周合并的PR按功能分类列出来                             |
