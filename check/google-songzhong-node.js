/**
 * Sub-Store Google 送中检测 + 改名脚本 · Node.js 版
 *
 * 适用：Sub-Store Node.js 版（Docker / 服务器自建）
 * 不适用：App 版（Surge / Loon / Egern），请用同目录下的 google-songzhong-app.js
 *
 * 做什么：
 *   只检查 Google 那边认不认这个节点，不查 ip-api / ipinfo 等第三方库。
 *   不限地区：美国、日本、新加坡、香港、台湾……所有节点都查，
 *   只要 Google 把出口 IP 判成中国大陆或香港，就在节点名最后加“送中”。
 *
 * 原理（lmc999 RegionRestrictionCheck 的 YouTube Premium 判断）：
 *   用每个节点自己去请求 https://www.youtube.com/premium
 *   返回页里出现 www.google.cn，说明 Google 的 GeoIP 库已把这个出口 IP
 *   标记成中国大陆 —— 就是“送中”。
 *   同时判 HK：Google 把 IP 判成 HK（google.com.hk / GL=HK）时，
 *   Gemini 同样不可用，所以也一起标“送中”。
 *
 * 实现方式（和 xream 的 http_meta_geo.js 同一套 HTTP META 机制）：
 *   先启动 HTTP META，把每个节点映射成一个本地代理端口，
 *   再让每个请求走对应节点的本地端口去访问 YouTube / Google，
 *   这样测到的就是该节点自己的落地情况，不是 Sub-Store 服务器的直连 IP。
 *
 * 效果：
 *   美国01      -> 美国01送中      （送中）
 *   日本02      -> 日本02          （正常，名字不动）
 *   新加坡03    -> 新加坡03        （检测失败超时/连不上，名字不动，不删节点）
 *
 * 用法：
 *   1. Sub-Store 里打开订阅 / 集合，加一个“脚本操作”
 *   2. 脚本类型选 Script Operator，填这个文件的远程链接：
 *      https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong-node.js
 *      或把全文粘贴进去
 *   3. 参数（链接后面加 #参数，可不加，用默认）：
 *      #concurrency=5&timeout=8000&retries=1&suffix=送中
 *
 * 参数：
 *   - concurrency 并发数，默认 5。别设太高，Google 会限流 / 弹验证
 *   - timeout 单个节点超时（毫秒），默认 8000
 *   - retries 失败重试次数，默认 1
 *   - retry_delay 重试延时（毫秒），默认 1000
 *   - suffix 追加的后缀，默认 送中
 *   - check_google=true/false 是否补查 google.com，默认 true
 *     （只有当 YouTube 那步拿不到明确地区时才补查）
 *   - cache=true/false 是否用缓存，默认 false。开缓存后重复跑会直接用上次结果，
 *     想每次都重新测就别开。
 *   - include_unsupported_proxy 包含官方不支持的协议，默认不包含
 *   - http_meta_host / http_meta_port / http_meta_protocol / http_meta_authorization
 *     HTTP META 服务地址，默认 http://127.0.0.1:9876
 *   - http_meta_start_delay HTTP META 启动后等待（毫秒），默认 3000
 *   - http_meta_proxy_timeout 每个节点在 HTTP META 里的耗时预算（毫秒），默认 10000
 *
 * 注意：
 *   - 机场是共享 IP，一个节点今天干净，明天可能被同机场别人开定位
 *     “连带送中”，要定期重跑，不是测一次就一劳永逸。
 *   - Gemini 不可用还可能是账号本身的地区问题，不只看 IP。
 */

async function operator(proxies = [], targetPlatform, context) {
  const $ = $substore
  const cacheEnabled = $arguments.cache
  const cache = scriptResourceCache

  const concurrency = parseInt($arguments.concurrency || 5)
  const timeout = parseInt($arguments.timeout || 8000)
  const retries = parseInt($arguments.retries ?? 1)
  const retryDelay = parseInt($arguments.retry_delay || 1000)
  const suffix = $arguments.suffix || '送中'
  const checkGoogle = String($arguments.check_google ?? 'true') !== 'false'
  const includeUnsupportedProxy = $arguments.include_unsupported_proxy

  const httpMetaHost = $arguments.http_meta_host ?? '127.0.0.1'
  const httpMetaPort = $arguments.http_meta_port ?? 9876
  const httpMetaProtocol = $arguments.http_meta_protocol ?? 'http'
  const httpMetaAuthorization = $arguments.http_meta_authorization ?? ''
  const httpMetaApi = `${httpMetaProtocol}://${httpMetaHost}:${httpMetaPort}`
  const httpMetaStartDelay = parseFloat($arguments.http_meta_start_delay ?? 3000)
  const httpMetaProxyTimeout = parseFloat($arguments.http_meta_proxy_timeout ?? 10000)

  const YT_URL = 'https://www.youtube.com/premium'
  const GOOGLE_URL = 'https://www.google.com/'
  const HEADERS = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    'accept-language': 'en-US,en;q=0.9',
    cookie:
      'YSC=FSCWhKo2Zgw; VISITOR_PRIVACY_METADATA=CgJERRIEEgAgYQ%3D%3D; PREF=f7=4000; __Secure-YEC=CgtRWTBGTFExeV9Iayjele2yBjIKCgJERRIEEgAgYQ%3D%3D; SOCS=CAISOAgDEitib3FfaWRlbnRpdHlmcm9udGVuZHVpc2VydmVyXzIwMjQwNTI2LjAxX3AwGgV6aC1DTiACGgYIgMnpsgY; VISITOR_INFO1_LIVE=Di84mAIbgKY; __Secure-BUCKET=CGQ',
  }

  // 转成 ClashMeta internal 节点，供 HTTP META 使用
  const internalProxies = []
  proxies.forEach((proxy, index) => {
    try {
      const node = ProxyUtils.produce([{ ...proxy }], 'ClashMeta', 'internal', {
        'include-unsupported-proxy': includeUnsupportedProxy,
      })?.[0]
      if (node) {
        for (const key in proxy) {
          if (/^_/i.test(key)) node[key] = proxy[key]
        }
        internalProxies.push({ ...node, _proxies_index: index })
      } else {
        proxies[index]._incompatible = true
      }
    } catch (e) {
      $.error(e)
    }
  })

  $.info(`核心支持节点数: ${internalProxies.length}/${proxies.length}`)
  if (!internalProxies.length) return proxies

  // 缓存：全部命中就直接返回
  if (cacheEnabled) {
    try {
      let allCached = true
      for (const proxy of internalProxies) {
        const id = getCacheId(proxy)
        const cached = cache.get(id)
        if (cached && typeof cached.songzhong === 'boolean') {
          applyResult(proxy, cached.songzhong)
        } else {
          allCached = false
          break
        }
      }
      if (allCached) {
        $.info('所有节点都有有效缓存 完成')
        return proxies
      }
    } catch (e) {}
  }

  const httpMetaTimeout = httpMetaStartDelay + internalProxies.length * httpMetaProxyTimeout
  let httpMetaPid
  let httpMetaPorts = []

  try {
    // 启动 HTTP META
    const res = await http({
      retries: 0,
      method: 'post',
      url: `${httpMetaApi}/start`,
      headers: { 'Content-type': 'application/json', Authorization: httpMetaAuthorization },
      body: JSON.stringify({ proxies: internalProxies, timeout: httpMetaTimeout }),
    })
    let body = res.body
    try {
      body = JSON.parse(body)
    } catch (e) {}
    const { ports, pid } = body || {}
    if (!pid || !ports) {
      throw new Error(`======== HTTP META 启动失败 ====\n${JSON.stringify(body)}`)
    }
    httpMetaPid = pid
    httpMetaPorts = ports
    $.info(`\n======== HTTP META 启动 ====\n[端口] ${ports}\n[PID] ${pid}\n`)

    $.info(`等待 ${httpMetaStartDelay / 1000} 秒后开始检测`)
    await $.wait(httpMetaStartDelay)

    await executeAsyncTasks(
      internalProxies.map((proxy) => () => check(proxy)),
      { concurrency }
    )
  } finally {
    // 关闭 HTTP META（启动失败时 pid 为空，跳过）
    if (httpMetaPid) {
      try {
        await http({
          method: 'post',
          url: `${httpMetaApi}/stop`,
          headers: { 'Content-type': 'application/json', Authorization: httpMetaAuthorization },
          body: JSON.stringify({ pid: [httpMetaPid] }),
        })
        $.info(`\n======== HTTP META 关闭 ====`)
      } catch (e) {
        $.error(e)
      }
    }
  }

  // 清掉过程字段
  proxies = proxies.map((p) => {
    delete p._incompatible
    return p
  })
  return proxies

  function applyResult(internalProxy, songzhong) {
    const original = proxies[internalProxy._proxies_index]
    if (!original) return
    if (songzhong && !original.name.endsWith(suffix)) {
      original.name = original.name + suffix
    }
  }

  function getCacheId(proxy) {
    return `google-songzhong:${JSON.stringify(
      Object.fromEntries(
        Object.entries(proxy).filter(([key]) => !/^(collectionName|subName|id|_.*)$/i.test(key))
      )
    )}`
  }

  // 判断一页 HTML 是不是 Google 眼里的 CN / HK
  function isSongZhong(body, headers) {
    const text = String(body || '')
    if (!text) return false
    if (text.includes('www.google.cn')) return true
    if (text.includes('google.com.hk')) return true
    const gl = text.match(/"INNERTUBE_CONTEXT_GL"\s*:\s*"([^"]+)"/)
    if (gl && (gl[1] === 'CN' || gl[1] === 'HK')) return true
    const loc = String((headers && (headers.location || headers.Location)) || '')
    if (loc.includes('google.com.hk') || loc.includes('google.cn')) return true
    return false
  }

  async function check(proxy) {
    const original = proxies[proxy._proxies_index]
    if (!original) return
    // 已经标过的跳过
    if (original.name.endsWith(suffix)) return

    const id = cacheEnabled ? getCacheId(proxy) : undefined
    try {
      if (cacheEnabled) {
        const cached = cache.get(id)
        if (cached && typeof cached.songzhong === 'boolean') {
          $.info(`[${original.name}] 使用成功缓存`)
          applyResult(proxy, cached.songzhong)
          return
        }
      }
    } catch (e) {}

    const index = internalProxies.indexOf(proxy)
    const proxyUrl = `http://${httpMetaHost}:${httpMetaPorts[index]}`

    // 1) 主查：YouTube Premium
    let songzhong = null // true=送中，false=正常，null=没拿到明确结论
    try {
      const res = await http({
        proxy: proxyUrl,
        method: 'get',
        headers: HEADERS,
        url: YT_URL,
      })
      const body = String(res.body || '')
      const status = parseInt(res.status || res.statusCode || 200)
      if (status === 200 && body.length > 1000) {
        if (isSongZhong(body, res.headers)) {
          songzhong = true
        } else if (body.includes('INNERTUBE_CONTEXT_GL')) {
          songzhong = false
        } else {
          $.info(`[${original.name}] YouTube 未拿到地区，补查 google.com`)
        }
      } else {
        $.info(`[${original.name}] YouTube 请求异常 status=${status}，补查 google.com`)
      }
    } catch (e) {
      $.error(`[${original.name}] YouTube 请求失败: ${e.message || e}，补查 google.com`)
    }

    // 2) 补查：google.com（只有上一步不明确时才跑）
    if (songzhong === null && checkGoogle) {
      try {
        const res = await http({
          proxy: proxyUrl,
          method: 'get',
          headers: {
            'User-Agent': HEADERS['User-Agent'],
            'accept-language': 'en-US,en;q=0.9',
          },
          url: GOOGLE_URL,
        })
        const body = String(res.body || '')
        songzhong = isSongZhong(body, res.headers)
      } catch (e) {
        $.error(`[${original.name}] google.com 也失败: ${e.message || e}，保持原名`)
      }
    }

    if (songzhong === true) {
      $.info(`[${original.name}] 送中`)
    } else if (songzhong === false) {
      $.info(`[${original.name}] 正常`)
    }
    if (songzhong !== null) {
      applyResult(proxy, songzhong)
      if (cacheEnabled) {
        try {
          cache.set(id, { songzhong })
        } catch (e) {}
      }
    }
    // songzhong === null：两次都失败，不改名、不删节点，下次再测
  }

  async function http(opt = {}) {
    const METHOD = opt.method || 'get'
    const TIMEOUT = parseFloat(opt.timeout || timeout)
    const RETRIES = parseFloat(opt.retries ?? retries)
    const RETRY_DELAY = parseFloat(opt.retry_delay ?? retryDelay)
    let count = 0
    const fn = async () => {
      try {
        return await $.http[METHOD]({ ...opt, timeout: TIMEOUT })
      } catch (e) {
        if (count < RETRIES) {
          count++
          await $.wait(RETRY_DELAY * count)
          return await fn()
        }
        throw e
      }
    }
    return await fn()
  }

  function executeAsyncTasks(tasks, { concurrency = 1 } = {}) {
    return new Promise((resolve, reject) => {
      let running = 0
      let index = 0
      function executeNextTask() {
        while (index < tasks.length && running < concurrency) {
          const currentTask = tasks[index++]
          running++
          currentTask()
            .catch((e) => $.error(e && e.message ? e.message : e))
            .finally(() => {
              running--
              executeNextTask()
            })
        }
        if (running === 0 && index >= tasks.length) resolve()
      }
      try {
        executeNextTask()
      } catch (e) {
        reject(e)
      }
    })
  }
}
