/**
 * 海外 H5 的 Cloudflare Pages 中间件：给「商户自己 fork 公开仓库 global 分支、部署到自己的 Cloudflare Pages、
 * 绑定自己域名」的情况，做和国内 1stshop/middleware.js 一样的事：
 *   - 页面（/ 和 /pages/...）：按访问域名和路径问 API 拿标题、描述、分享图，写进 <head>
 *     （分享到 Facebook / WhatsApp 等的预览卡片、搜索引擎都读这里）
 *     同时写入结构化数据（JSON-LD）和正文快照，给不执行 JS 的 AI 抓取工具看（GEO）
 *   - /sitemap.xml、/robots.txt、/llms.txt、搜索引擎站长平台验证文件：按商户返回
 *   （/ads.txt 在 functions/ads.txt.js）
 *   - 带哈希的 JS / CSS 设一年的浏览器缓存（平台店铺也靠这里，见 HASHED_RE）
 *
 * 店铺子域名（*.{SHOP_SUBDOMAIN_DOMAIN}，海外 1stshop.net）和 CNAME 到 shop.1stshop.net 的自定义域名先经过 Worker「1stshop-h5-router」
 * （仓库存档 cloudflare/h5-router.js），那里已经做了这些事，并且对 Pages 的结果做了不分域名的共享缓存；
 * 那个 Worker 转发时带 X-Customer-Domain 请求头，这里见到就直接放行（在这里改写会被共享缓存串到别的店）。
 *
 * 只在 Cloudflare 上运行（请求带 request.cf）；万一 EdgeOne 也执行到这里就放行，国内由 middleware.js 处理。
 * 任何一步出错都返回原来的静态页面，不影响商城打开。
 */
// functions/ 只发布到海外 global 分支。Pages 项目的环境变量 H5_API_BASE 优先（加地区 / 换域名时改它），没配用海外 API
const DEFAULT_API = 'https://api.1stshops.com';
let API = DEFAULT_API;

const isAsset = (pathname) => /\.[a-z0-9]{1,8}$/i.test(pathname);
const SITE_VERIFY_RE = /^\/(baidu_verify_[A-Za-z0-9_-]+\.html|google[0-9a-f]+\.html|BingSiteAuth\.xml|sogousiteverification\.txt|bdunion\.txt)$/;

async function fetchWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function proxyText(apiUrl, fallbackType, maxAge) {
  try {
    const res = await fetchWithTimeout(apiUrl, 5000);
    if (res.ok) {
      return new Response(await res.text(), {
        headers: { 'Content-Type': res.headers.get('Content-Type') || fallbackType, 'Cache-Control': `public, max-age=${maxAge}` },
      });
    }
  } catch (e) {}
  return null;
}

function robotsTxt(host) {
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /pages/user/',
    'Disallow: /pages/auth/',
    'Disallow: /pages/cart/',
    'Disallow: /pages/chat/',
    'Disallow: /pages/store/checkout',
    'Disallow: /pages/store/pay-result',
    '',
    `Sitemap: https://${host}/sitemap.xml`,
    '',
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
}

const esc = (s) => String(s || '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 结构化数据（schema.org JSON-LD）：JSON 里的 < 转成 \u003c，防止内容里的 </script> 提前结束标签 */
function ldTags(list) {
  if (!Array.isArray(list)) return '';
  return list.filter((x) => x && typeof x === 'object')
    .map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, '\\u003c')}</script>`)
    .join('\n    ');
}

/**
 * 页面正文的纯文字版：给不执行 JS 的搜索引擎 / AI 抓取工具看。放在 #app 外面（商城用 createSSRApp，
 * 放进 #app 会被当成服务端渲染结果去「激活」），浏览器执行到紧跟着的脚本就删掉，顾客看不到。
 */
function snapshotHtml(s) {
  if (!s || !s.heading) return '';
  const facts = (Array.isArray(s.facts) ? s.facts : [])
    .filter((f) => Array.isArray(f) && f[0] && f[1])
    .map((f) => `<li>${esc(f[0])}: ${esc(f[1])}</li>`).join('');
  const paras = String(s.text || '').split('\n').filter(Boolean).map((t) => `<p>${esc(t)}</p>`).join('');
  // 只认站内相对地址（/ 开头，且不是 // 或 /\ 这种会跳到别的网站的写法）
  const links = (Array.isArray(s.links) ? s.links : [])
    .filter((l) => l && l.text && /^\/(?![/\\])/.test(String(l.href || '')))
    .map((l) => `<li><a href="${esc(l.href)}">${esc(l.text)}</a></li>`).join('');
  return `<main id="seo-snapshot"><h1>${esc(s.heading)}</h1>${facts ? `<ul>${facts}</ul>` : ''}${paras}${links ? `<nav><ul>${links}</ul></nav>` : ''}</main>`
    + '<script>(function(){var e=document.getElementById("seo-snapshot");if(e)e.parentNode.removeChild(e)})()</script>';
}

/**
 * 把 SEO 信息写进 index.html：<head> 里的标题、描述、分享卡片、结构化数据，<body> 开头的正文快照。
 * 和 1stshop/functions/_middleware.js、cloudflare/h5-router.js 的 injectSeo 一致，改时三处一起改。
 * replace 一律用函数：内容里的 $& / $1 不会被当成替换模式。
 */
function injectSeo(html, seo) {
  // 标签页图标换成商户 logo（静态页里是平台 logo，搜索结果和收藏夹也读这里）
  if (seo.icon) {
    const iconTags = `<link rel="icon" href="${esc(seo.icon)}" />\n    <link rel="apple-touch-icon" href="${esc(seo.icon)}" />`;
    html = /<link[^>]*rel="icon"[^>]*>/i.test(html)
      ? html.replace(/<link[^>]*rel="icon"[^>]*>/i, () => iconTags)
      : html.replace(/<\/head>/i, () => `    ${iconTags}\n  </head>`);
  }
  const snapshot = snapshotHtml(seo.snapshot);
  if (snapshot) html = html.replace(/<body[^>]*>/i, (m) => `${m}\n    ${snapshot}`);
  const tags = [
    `<title>${esc(seo.title)}</title>`,
    '<meta name="x-seo" content="1" />', // 告诉前端：标题由服务器写好了，不要再覆盖成店铺名
    seo.description ? `<meta name="description" content="${esc(seo.description)}" />` : '',
    seo.keywords ? `<meta name="keywords" content="${esc(seo.keywords)}" />` : '',
    seo.url ? `<link rel="canonical" href="${esc(seo.url)}" />` : '',
    '<meta property="og:type" content="website" />',
    `<meta property="og:title" content="${esc(seo.title)}" />`,
    seo.description ? `<meta property="og:description" content="${esc(seo.description)}" />` : '',
    seo.image ? `<meta property="og:image" content="${esc(seo.image)}" />` : '',
    seo.url ? `<meta property="og:url" content="${esc(seo.url)}" />` : '',
    seo.siteName ? `<meta property="og:site_name" content="${esc(seo.siteName)}" />` : '',
    // X（Twitter）读 twitter:card 决定卡片样式，没有时只显示小图
    `<meta name="twitter:card" content="${seo.image ? 'summary_large_image' : 'summary'}" />`,
    ldTags(seo.jsonLd),
  ].filter(Boolean).join('\n    ');
  return /<title>[\s\S]*?<\/title>/i.test(html)
    ? html.replace(/<title>[\s\S]*?<\/title>/i, () => tags)
    : html.replace(/<\/head>/i, () => `    ${tags}\n  </head>`);
}

async function withSeo(pageRes, host, url) {
  const type = pageRes.headers.get('Content-Type') || '';
  if (pageRes.status !== 200 || !type.includes('text/html')) return pageRes;
  const path = url.pathname.replace(/^\/+/, '');
  const id = url.searchParams.get('id') || '';
  const seoUrl = `${API}/api/public/seo/${encodeURIComponent(host)}?path=${encodeURIComponent(path)}${id ? `&id=${encodeURIComponent(id)}` : ''}`;
  const [html, seoRes] = await Promise.all([pageRes.clone().text(), fetchWithTimeout(seoUrl, 1500).catch(() => null)]);
  if (!seoRes || !seoRes.ok) return pageRes;
  let seo = null;
  try { seo = await seoRes.json(); } catch (e) { seo = null; }
  if (!seo || !seo.title) return pageRes;
  return new Response(injectSeo(html, seo), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
}

/**
 * Pages 会把 /pages/store/index 这类以 index 结尾的网址 308 跳转成 /pages/store/，商城路由认不出就白屏。
 * 这类页面直接取首页的 index.html（单页应用，所有页面同一份），网址不变。
 */
const INDEX_PAGE_RE = /^\/pages\/(?:.+\/)?index$/;

/**
 * 文件名带内容哈希的 JS / CSS（/assets/index-CfIKffzL.js）：内容变了文件名就变，让浏览器存一年、不再每次来问有没有更新。
 * 必须核对返回的类型：文件不存在时（发布后旧文件就没了）Pages 回的是 200 + 首页 HTML（_redirects），
 * 域名的浏览器缓存设置还会让它存 4 小时，这段时间刷新也打不开，所以改成 404、不许存。
 * 国内 EdgeOne 自己会设，但只认带数字的哈希，所以 vite.config.ts 里哈希用十六进制。
 */
const HASHED_RE = /^\/assets\/[^/]+[.-][A-Za-z0-9_-]{8}\.(js|css)$/;

async function hashedAsset(res, ext) {
  const type = res.headers.get('Content-Type') || '';
  if (res.status === 200 && type.includes('text/html')) {
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (res.status !== 200 || !type.includes(ext === 'js' ? 'javascript' : 'text/css')) return res;
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return out;
}

export async function onRequest(context) {
  const { request } = context;
  const indexPage = (request.method === 'GET' || request.method === 'HEAD') && INDEX_PAGE_RE.test(new URL(request.url).pathname);
  const next = () => (indexPage ? context.next(new Request(new URL('/', request.url), request)) : context.next());
  // 和店铺无关，经过平台 Worker 的请求也在这里设（Worker 原样转给浏览器）
  const hashed = HASHED_RE.exec(new URL(request.url).pathname);
  if (hashed) return hashedAsset(await next(), hashed[1]);
  // 经过平台 Worker 的请求 / 不在 Cloudflare 上：交给别处
  if (!request.cf || request.headers.get('X-Customer-Domain')) return next();
  API = String((context.env && context.env.H5_API_BASE) || '').trim().replace(/\/+$/, '') || DEFAULT_API;
  try {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase();
    const p = url.pathname;
    if (p === '/sitemap.xml') {
      const res = await proxyText(`${API}/api/public/sitemap/${encodeURIComponent(host)}`, 'application/xml; charset=utf-8', 3600);
      if (res) return res;
    } else if (p === '/robots.txt') {
      return robotsTxt(host);
    } else if (p === '/llms.txt') {
      const res = await proxyText(`${API}/api/public/llms-txt/${encodeURIComponent(host)}`, 'text/markdown; charset=utf-8', 3600);
      if (res) return res;
    } else if (SITE_VERIFY_RE.test(p)) {
      const res = await proxyText(`${API}/api/public/site-verify/${encodeURIComponent(host)}/${encodeURIComponent(p.slice(1))}`, 'text/plain; charset=utf-8', 300);
      if (res) return res;
    } else if (request.method === 'GET' && !isAsset(p)) {
      const pageRes = await next();
      try {
        return await withSeo(pageRes, host, url);
      } catch (e) {
        return pageRes; // 改写出错：原样返回静态页面
      }
    }
  } catch (e) {
    console.error('[_middleware] 出错，退回静态页面', e);
  }
  return next();
}
