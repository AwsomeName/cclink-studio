import { useState } from 'react'

type Student = { id: string; name: string; topic: string }
type Records = { students: Student[] }
type Studio = {
  data: Records | null
  preview: boolean
  save: (next: Records) => Promise<void>
  setDirty: (dirty: boolean) => void
}

export default function App({ studio }: { studio: Studio }) {
  const [data, setData] = useState<Records>(studio.data ?? { students: [] })
  const [name, setName] = useState('')
  const [topic, setTopic] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  async function addStudent() {
    if (!name.trim() || busy) return
    const row = { id: crypto.randomUUID(), name: name.trim(), topic: topic.trim() }
    const next = { ...data, students: [...data.students, row] }
    setBusy(true)
    try {
      await studio.save(next)
      setData(next)
      setName('')
      setTopic('')
      setMessage(studio.preview ? '仅在本次预览中有效' : '已保存到我的空间')
    } catch (error) {
      setMessage(String(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <main>
      <header>
        <small>科研工作台</small>
        <h1>学生管理</h1>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void addStudent()
        }}
      >
        <label>
          学生姓名
          <input
            value={name}
            disabled={busy}
            required
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            placeholder="输入姓名"
          />
        </label>
        <label>
          研究方向
          <input
            value={topic}
            disabled={busy}
            maxLength={200}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="选填"
          />
        </label>
        <button disabled={busy || !name.trim()}>添加学生</button>
      </form>
      <p role="status">{message}</p>
      <h2>学生名单 · {data.students.length}</h2>
      {!data.students.length && <p>还没有学生。填写上方信息，添加第一条记录。</p>}
      {data.students.map((row) => (
        <article key={row.id}>
          <strong>{row.name}</strong>
          <span>{row.topic || '未填写方向'}</span>
        </article>
      ))}
    </main>
  )
}
