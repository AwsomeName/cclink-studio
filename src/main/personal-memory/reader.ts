import { address, type Deployment } from '../../shared/personal-memory'

// A single self-contained Worker module. Never embed management credentials.
export function readerSource(d: Deployment) {
  const config = {
    issuer: 'https://' + d.team,
    audience: d.aud,
    email: d.email,
    origin: address(d),
    database: d.db,
  }
  return (
    'const config=' +
    JSON.stringify(config) +
    ';\n' +
    String.raw`
function decode(s) {
  return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0))
}
async function owner(request) {
  const parts=(request.headers.get('Cf-Access-Jwt-Assertion')||'').split('.')
  if(parts.length!==3)return false
  const [h,p,s]=parts
  const header=JSON.parse(new TextDecoder().decode(decode(h)))
  if(header.alg!=='RS256'||!header.kid)return false
  const response=await fetch(config.issuer+'/cdn-cgi/access/certs',{redirect:'error'})
  if(!response.ok)return false
  const jwk=(await response.json()).keys.find(k=>k.kid===header.kid && k.kty==='RSA')
  if(!jwk)return false
  const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify'])
  if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(s),new TextEncoder().encode(h+'.'+p)))return false
  const claims=JSON.parse(new TextDecoder().decode(decode(p)))
  const now=Date.now()/1000
  return claims.iss===config.issuer && [claims.aud].flat().includes(config.audience) &&
    Number.isFinite(claims.exp) && claims.exp>now && (!claims.nbf||claims.nbf<=now) &&
    claims.type==='app' && claims.email?.toLowerCase()===config.email
}
function escapeHtml(s){
  return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
}
export default {
  async fetch(request,{DB}){
    const url=new URL(request.url)
    const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer',
      'Content-Type':'text/html; charset=utf-8','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'"}
    const reply=(text,status=200)=>new Response(text,{headers,status})
    if(url.origin!==config.origin || request.method!=='GET')return reply('只读',405)
    if(!await owner(request).catch(()=>false))return reply('请以本人身份登录',403)
    if(url.pathname==='/verify'){
      // Only the temporary deployment challenge can be acknowledged. Never write the library.
      const nonce=url.searchParams.get('id')
      await DB.prepare('SELECT body FROM memory_snapshot WHERE id=1').first()
      const result=await DB.prepare("UPDATE memory_probe SET seen=1 WHERE id=? AND expires>?").bind(nonce,Date.now()).run()
      return result.meta.changes===1?reply('已验证本人只读访问。请返回 Studio。'):reply('验证已过期',410)
    }
    if(url.pathname!=='/')return reply('未找到',404)
    const row=await DB.prepare('SELECT body FROM memory_snapshot WHERE id=1').first()
    const q=(url.searchParams.get('q')||'').slice(0,160).trim().toLowerCase()
    const entries=JSON.parse(row?.body||'[]').filter(e=>[e.folder,e.title,e.text].some(t=>t.toLowerCase().includes(q)))
    return reply('<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width,initial-scale=1"><title>私人记忆</title><style>body{color-scheme:light dark;font:16px/1.65 system-ui;background:Canvas;color:CanvasText;margin:2rem auto;max-width:45rem;padding:0 1rem;overflow-wrap:anywhere}p{white-space:pre-wrap}article{border-top:1px solid #8886;padding:1rem 0}input,button{font:inherit;margin:0 .2rem 1rem 0}small{opacity:.7}</style><h1>记忆 <small>· 只读</small></h1><form><input name="q" placeholder="搜索标题、分类与正文" value="'+escapeHtml(q)+'"><button>搜索</button></form>'+
      (entries.map(e=>'<article><small>'+escapeHtml(e.folder)+' · v'+escapeHtml(e.version)+'</small><h2>'+escapeHtml(e.title)+'</h2><p>'+escapeHtml(e.text)+'</p></article>').join('')||'没有匹配的记忆')+'</html>')
  }
}
`
  )
}
