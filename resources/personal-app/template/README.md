# 我的空间

只有「应用/」里的源码归这次修改。不要操作 Git、改 Studio、安装依赖、读取个人资料或替换整个应用。请在「个性化」预览并确认，提交和回滚由用户管理。

## 只调整页面布局

只改布局时，保留原来的 React 组件、工具栏、快捷键和保存逻辑。只在应用目录下创建或编辑 `页面id-布局.css`，每页一个，文件名用 App.tsx 里的 id。不要改 TSX、公共样式和业务文件。例子是 `日记-布局.css`，只把日记正文居中、收窄并增加上方留白

```css
.tiptap-editor { padding-top: 36px; }
.tiptap { max-width: 640px; margin-inline: auto; }
```

- 日记正文用 .tiptap，正文外层用 .tiptap-editor，日期切换用 .diary-day-nav，编辑工具栏用 .editor-toolbar。今天使用相同的类，但只有在 今天-布局.css 中才调整它。其他业务页请先在对应组件找到目标区域的现有类名。
- 只使用类选择器，可组合多个类、空格、> 和逗号。支持宽高、最小最大宽高、margin、padding、gap、border-radius、font-size、line-height、letter-spacing、text-align、box-sizing、display、flex-direction、flex-wrap、flex-grow、flex-shrink、flex-basis、order、align-items、align-self、justify-content、grid-template-columns 和 grid-template-rows。使用非负 px、em、rem、ch、% 或 0，网格轨道也可用整数 fr。每文件最多 32 条规则、8 KB。
- 不要使用定位、隐藏、函数、变量、伪类、属性选择器、标签选择器、!important、外链、嵌套或 @ 规则。预览应显示「局部布局 · 日记」且日记不在「定制页面」内。若需求超出局部布局的范围，先向用户说明整页替换会改变哪些交互，避免擅自替换整页。

## 直接修改 React 业务组件

要在原位置改内容，直接改 `space-views` 下对应的 TSX。保留原来的事件、编辑器、表单和保存代码。可以改已有文字、按钮的 aria-label 和 title，调整同一父节点下子元素的顺序，或增加标题、段落、局部布局样式。在日记的 DiaryDayView.tsx 中，例如可把下面这行加到现有 article 前面，日期会随翻篇更新。

```tsx
<h3 style={{ marginTop: 12 }}>阅读笔记 · {selected}</h3>
```

需要交互时，在同一个文件里新增独立的顶层函数组件，把状态和点击逻辑放在里面。直接在想要的位置插入 `<ReadingCounter />`。例如日记页的 diary-today 容器内、原 article 之前。复用文件中的 useState。

```tsx
function ReadingCounter() {
  const [count, setCount] = useState(0)
  return <button type="button" onClick={() => setCount(n => n + 1)}>阅读计数 {count}</button>
}
```

每页支持一处独立交互区，高 32px，宽度最多 152px。多个按钮可放进同一个组件。不要在循环中插入，不要引用原页面的变量或把资料传给交互组件，同页不要再注册 actions。静态文字可以直接展示日记的 selected、today、entries.length、dated.length，主页的 list.length，计划的 today、dated.length、tasks.length，定时整理的 tasks.length，手记的 kind.title、kind.fields.length、today、diaries.length。这些值只在原页面展示。

确认区应显示「局部组件」及目标页面。若显示「定制页面」，说明改动会替换整页，原编辑器和保存流程可能改变。只要求局部修改时先缩小改动再预览，避免整页替换。

## 只新增一个按钮或小控件

需要在原工具栏或页顶增加控件时，可以在 App.tsx 追加 `export const actions`，用页面 id 指定位置。已存在 actions 时合并到原对象，保留原有控件。组件可从新建的 TSX 模块导入，样式写在组件内。不要为了新增控件改公共布局或全局样式。例如

```tsx
import { useState } from 'react'

function Counter() {
  const [count, setCount] = useState(0)
  return <button onClick={() => setCount(count + 1)}>计数 {count}</button>
}

export const actions = { '主页': Counter }
```

主页使用原工具栏右侧，其他业务页使用顶部一行。控件高度 32px，主页建议宽度不超过 120px。预览时在示例页上方试用。只加控件的页面仍用 Studio 原编辑器、表单和保存流程。控件可以通过 studio.data、studio.save 存应用 JSON 和调用 studio.navigate，不能读写日记等业务资料。需要更改现有业务流程时才修改对应页面源码。

## 修改已有页面

直接编辑 space-views 中的 React 组件、数据解析函数和 CSS。保留其他页面、原有文件路径和数据格式。

| 功能 | 文件 |
| --- | --- |
| 今天、页面分发、日记索引 | PersonalDiaryHome.tsx |
| 主页、长期计划 | DiaryLongTermHome.tsx、diary-long-term-plan.ts |
| 日记 | DiaryDayView.tsx |
| 周、月、年度计划 | DiaryPlans.tsx |
| 事务 | DiaryAffairsView.tsx、diary-affairs.ts |
| 科技日报 | TechDailyDayView.tsx |
| 定时整理 | DiaryTasksView.tsx |
| 财务、健康、饮食、心理 | DiaryLedgerView.tsx、diary-ledger.ts、diary-ledger-chart.tsx |
| 饮食、食物采购 | DiaryDietView.tsx、diary-diet.ts、FoodPurchases.tsx |
| 心理 | DiaryMindView.tsx、diary-mind.ts |
| 同步入口 | DiarySyncView.tsx，凭证与同步操作归 Studio |

优先只改目标页自己的文件。例如主页用 DiaryLongTermHome.tsx 和 diary-long-term-home.css。修改导航名称、顺序或首页只编辑 App.tsx 里的 space。新增页面或整体替换某一页用静态 pages 对象。其他页继续用原来的工作台编辑、保存、任务和同步流程。

如果只改共享文件中的部分页面，在该文件第一行声明影响范围。例如只改财务页时，在 DiaryLedgerView.tsx 首行写 `/* @space-pages 财务 */`，组件内部用 kind.title === '财务' 区分。只改今天就在 PersonalDiaryHome.tsx 首行写 `/* @space-pages 今天 */`。共享 CSS 也适用。多个页面用空格分隔，同步的 id 为 Git。保留已有改动的页面 id。该声明只缩小运行范围，不授予权限。修改公共布局 Space、全局样式或共享模块而不限定范围，会影响它们覆盖的页面。预览时核对 Studio 列出的定制页面，超出需求时先修正。

定制页面在独立沙箱中运行，保存到可同步文件需要额外确认，完整编辑器从「大纲」打开。预览只使用示例资料。

## 运行与资料

本地 React 模块支持 .ts、.tsx、.css，文件放在本目录或 space-views。仅可导入应用内模块、react、markdown-it 和源码中已有的三个 space-host 模块。后者由 Studio 注入，无需在磁盘上创建。没有网络、Node 和工作台权限。

预览只用示例资料。确认授权后，spaceServices.fs 可在虚拟根 /space 读写原来的日记、计划、科技日报和五个手记文件。复用页面传入的路径，先读后写，处理冲突。不可指定其他项目。模型、跨项目导入、定时任务管理及同步由 Studio 确认并执行。同步凭证只能在 Studio 填写。

## 导航与新增页面

App.tsx 导出静态对象 space。home 填首页 id，calendar 控制日历，pages 决定左栏顺序。label 改名，short 缩写，note 添加说明。文件、同步、个性化由 Studio 保留。隐藏页面不删文件或停止任务。

在 App.tsx 的 space.pages 数组中添加任意多个入口（导航总数最多 32 个），例如 `{ id: 'custom:students', label: '学生' }` 和 `{ id: 'custom:courses', label: '课程' }`。custom: 后为小写英文字母开头的短名称，可含数字和连字符，最长 32 个字符。home 也可指定这些 id。然后在 App.tsx 导出组件表，例如

```tsx
export const pages = {
  'custom:students': Students,
  'custom:courses': Courses,
  '主页': MyDashboard,
}
```

组件可以定义在同一文件，也可从同级 .tsx 文件导入。每个组件收到 page 和 studio。Space 负责所有页面的公共布局，可直接更改。未在 pages 中替换的原页面由 space-views/PersonalDiaryHome.tsx 分发。旧版「应用」入口仍可用默认导出。

studio.navigate(id) 切换到已声明的业务页面。studio.preview 表示使用临时数据，studio.data 是当前应用 JSON 或 null。使用 await studio.save(next) 保存完整 JSON，最多 1 MB。保留其他页面的字段，用 studio.setDirty(true) 标记未保存内容。仅保留 custom: 和应用入口时不申请日记等业务资料权限。
