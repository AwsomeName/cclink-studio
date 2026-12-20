import { template } from './custom-project'

export function dashboardTemplate(name: string) {
  const files = template(name)
  files['App.tsx'] = `import {useEffect,useState} from 'react'
export const space = { version: 1, home: 'custom:home', calendar: false, pages: [{ id: 'custom:home', label: '首页' }] }

export default function App(){
  const [state,setState]=useState({source:'preview'})
  useEffect(()=>{
    let closed=false, timer
    async function refresh(){
      try{
        const response=await fetch('/summary',{cache:'no-store'})
        const data=await response.json()
        if(!closed) setState(response.ok ? data : {source:'offline'})
      }catch{
        if(!closed) setState({source:'offline'})
      }
      if(!closed)timer=setTimeout(refresh,2000)
    }
    void refresh()
    return ()=>{closed=true;clearTimeout(timer)}
  },[])
  const values=state.source==='preview'?{pending:12,passed:36,failed:3}:state.summary
  return <main>
    <p>发版测试　/　最新批次</p>
    <h1>{${JSON.stringify(name)}}</h1>
    <p>{state.source==='preview'?'示例数据 · 授权后显示本机批次统计':state.source==='live'?'本机管理端 · 实时数据':'未连接 · 请检查授权'}</p>
    {values?<section>{[['pending','待测试'],['passed','通过'],['failed','待修复']].map(([key,label])=>
      <article key={key}><span>{label}</span><strong data-count={key}>{values[key]}</strong></article>)}</section>
      :state.source==='live'&&<p>暂无批次，请先在原版管理端新建批次。</p>}
  </main>
}
`
  files['style.css'] +=
    'section{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:14px;margin-top:26px}article{border:1px solid #8884;background:#8881;padding:20px;border-radius:9px}strong{font-size:36px;display:block;font-variant-numeric:tabular-nums}article:nth-child(2) strong{color:#47b693}article:nth-child(3) strong{color:#df876a}'
  return files
}
