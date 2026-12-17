# 我的空间应用

只修改当前目录里的应用源码。入口是 App.tsx 的默认 React 组件，收到 studio 属性。
支持 React、同层 .ts 和 .tsx 模块（相对导入）及 style.css。无需安装依赖或启动服务。
文件名使用文字、数字、下划线或短横线。所有样式表自动加载。

- studio.preview 表示预览。预览使用临时数据，退出即清空。
- studio.data 是打开页面时的 JSON 数据，首次为 null。保留未知字段和历史记录，给新增字段设置缺省值。
- await studio.save(next) 保存完整 JSON（最多 1 MB），成功后自行更新组件状态。处理失败，不要在加载页面时自动覆盖资料。
- studio.setDirty(true) 标记未保存编辑，保存成功自动清除。放弃编辑后可传 false。
- 页面不能访问 Node、系统 API、网络和未授权资料。不要读取其他目录、改 Git 或修改 Studio。
- 修改后回到「个性化」预览并由用户确认应用。请自行用 Git 管理源码。
