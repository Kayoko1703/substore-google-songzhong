/**
 * Google 送中检测（Sub-Store）
 *
 * 批量检测订阅里的全部节点，只查 Google。送中的节点，名字最后加“送中”。
 * 用每个节点请求 https://www.youtube.com/premium，返回页含 www.google.cn 或 GL=CN/HK 即送中。
 * App 版（Surge / Loon / Egern）和 Node.js 版共用，自动识别。
 *
 * 参数
 * - [concurrency] 并发数 默认 10
 * - [timeout] 超时（毫秒）默认 3000
 * - [retries] 重试次数 默认 0
 * - [retry_delay] 重试延时（毫秒）默认 500
 * - [suffix] 追加的后缀 默认 送中
 * - [check_google] YouTube 拿不到地区时是否补查 google.com 默认 false
 * - [cache] 是否用缓存 默认 true
 * - [cache_ttl_hours] 缓存有效期（小时）默认 6
 * - [max_time] 总耗时上限（毫秒）默认 15000，超了剩下的节点留着下次测
 * - [include_unsupported_proxy] 包含官方不支持的协议 默认不包含
 * - [http_meta_host] HTTP META 地址 默认 127.0.0.1
 * - [http_meta_port] HTTP META 端口 默认 9876
 * - [http_meta_protocol] HTTP META 协议 默认 http
 * - [http_meta_authorization] HTTP META Authorization 默认无
 * - [http_meta_start_delay] HTTP META 启动等待（毫秒）默认 1500
 * - [http_meta_proxy_timeout] 每个节点耗时（毫秒）默认 5000
 */

async function operator(proxies = [], targetPlatform, context) {
  const $ = $substore
  const { isLoon, isSurge, isNode, isEgern } = $.env || {}

  const startedAt = Date.now()
  const concurrency = parseInt($arguments.concurrency || 10)
  const timeout = parseInt($arguments.timeout || 3000)
  const retries = parseInt($arguments.retries ?? 0)
  const retryDelay = parseInt($arguments.retry_delay || 500)
  const suffix = $arguments.suffix || '送中'
  const checkGoogle = String($arguments.check_google ?? 'false') !== 'false'
  const maxTime = parseInt($arguments.max_time || 15000)
  const cacheTtlMs = parseInt($arguments.cache_ttl_hours || 6) * 3600 * 1000
  const cache = typeof scriptResourceCache !== 'undefined' ? scriptResourceCache : null
  const cacheEnabled = cache && String($arguments.cache ?? 'true') !== 'false'
  const includeUnsupportedProxy = $arguments.include_unsupported_proxy
  const outOfTime = () => Date.now() - startedAt > maxTime

  const YT_URL = 'https://www.youtube.com/premium'
  const GOOGLE_URL = 'https://www.google.com/'
  // check.sh 同款 UA + Cookie，少走同意页，更容易拿到真实地区
  const HEADERS = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    'accept-language': 'en-US,en;q=0.9',
    cookie:
      'YSC=FSCWhKo2Zgw; VISITOR_PRIVACY_METADATA=CgJERRIEEgAgYQ%3D%3D; PREF=f7=4000; __Secure-YEC=CgtRWTBGTFExeV9Iayjele2yBjIKCgJERRIEEgAgYQ%3D%3D; SOCS=CAISOAgDEitib3FfaWRlbnRpdHlmcm9udGVuZHVpc2VydmVyXzIwMjQwNTI2LjAxX3AwGgV6aC1DTiACGgYIgMnpsgY; VISITOR_INFO1_LIVE=Di84mAIbgKY; __Secure-BUCKET=CGQ',
  }

  // —— 自动识别版本，分流 ——
  if (isNode) {
    $.info('[Google 送中检测] Node.js 版（HTTP META）')
    return await runNode(proxies)
  }
  if (isSurge || isLoon || isEgern) {
    $.info('[Google 送中检测] App 版（Surge/Loon/Egern）')
    return await runApp(proxies)
  }
  throw new Error('无法识别运行环境：请在 Sub-Store App 版（Surge/Loon/Egern）或 Node.js 版里使用')

  // 判断一页 HTML 是不是 Google 眼里的 CN / HK（两版共用）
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

  function getCacheId(proxy) {
    try {
      return `google-songzhong:${JSON.stringify(
        Object.fromEntries(
          Object.entries(proxy).filter(([key]) => !/^(collectionName|subName|id|_.*)$/i.test(key))
        )
      )}`
    } catch (e) {
      return `google-songzhong:${proxy.name || ''}:${proxy.server || ''}:${proxy.port || ''}`
    }
  }

  function cacheGet(proxy) {
    if (!cacheEnabled) return undefined
    try {
      const c = cache.get(getCacheId(proxy))
      if (c && typeof c.songzhong === 'boolean' && (!c.t || Date.now() - c.t < cacheTtlMs)) return c.songzhong
    } catch (e) {}
    return undefined
  }

  function cacheSet(proxy, songzhong) {
    if (!cacheEnabled) return
    try {
      cache.set(getCacheId(proxy), { songzhong, t: Date.now() }, cacheTtlMs)
    } catch (e) {}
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

  // —— App 版：policy-descriptor 走节点 ——
  async function runApp(list) {
    const target = isLoon ? 'Loon' : isEgern ? 'Egern' : 'Surge'
    await executeAsyncTasks(
      list.map((proxy) => () => checkApp(proxy)),
      { concurrency }
    )
    return list

    async function checkApp(proxy) {
      if (proxy.name.endsWith(suffix)) return
      const cached = cacheGet(proxy)
      if (typeof cached === 'boolean') {
        if (cached) proxy.name = proxy.name + suffix
        return
      }
      if (outOfTime()) return
      let node
      try {
        if (isEgern) {
          node = JSON.stringify(
            ProxyUtils.produce([proxy], target, 'internal', {
              'include-unsupported-proxy': includeUnsupportedProxy,
            })[0]
          )
        } else {
          node = ProxyUtils.produce([proxy], target, undefined, {
            'include-unsupported-proxy': includeUnsupportedProxy,
          })
        }
      } catch (e) {
        $.error(`[${proxy.name}] 生成节点失败: ${e.message || e}`)
        return
      }
      if (!node) {
        $.error(`[${proxy.name}] 不兼容当前客户端，跳过`)
        return
      }

      // 1) 主查：YouTube Premium
      try {
        const res = await http({
          method: 'get',
          headers: HEADERS,
          url: YT_URL,
          'policy-descriptor': node,
          node,
        })
        const body = String(res.body || '')
        const status = parseInt(res.status || res.statusCode || 200)
        if (status === 200 && body.length > 1000) {
          if (isSongZhong(body, res.headers)) {
            cacheSet(proxy, true)
            proxy.name = proxy.name + suffix
            $.info(`[${proxy.name}] 送中（YouTube Premium 含 www.google.cn / GL=CN-HK）`)
            return
          }
          if (body.includes('INNERTUBE_CONTEXT_GL')) {
            cacheSet(proxy, false)
            $.info(`[${proxy.name}] 正常`)
            return
          }
          $.info(`[${proxy.name}] YouTube 未拿到地区，补查 google.com`)
        } else {
          $.info(`[${proxy.name}] YouTube 请求异常 status=${status}，补查 google.com`)
        }
      } catch (e) {
        $.error(`[${proxy.name}] YouTube 请求失败: ${e.message || e}，补查 google.com`)
      }

      // 2) 补查：google.com（默认不开，只有上一步不明确且用户开了才跑）
      if (!checkGoogle || outOfTime()) return
      try {
        const res = await http({
          method: 'get',
          headers: {
            'User-Agent': HEADERS['User-Agent'],
            'accept-language': 'en-US,en;q=0.9',
          },
          url: GOOGLE_URL,
          'policy-descriptor': node,
          node,
        })
        const hit = isSongZhong(String(res.body || ''), res.headers)
        cacheSet(proxy, hit)
        if (hit) {
          proxy.name = proxy.name + suffix
          $.info(`[${proxy.name}] 送中（google.com 判 CN/HK）`)
        } else {
          $.info(`[${proxy.name}] 正常（google.com 未判 CN/HK）`)
        }
      } catch (e) {
        $.error(`[${proxy.name}] google.com 也失败: ${e.message || e}，保持原名`)
      }
    }
  }

  // —— Node.js 版：HTTP META ——
  async function runNode(list) {
    const httpMetaHost = $arguments.http_meta_host ?? '127.0.0.1'
    const httpMetaPort = $arguments.http_meta_port ?? 9876
    const httpMetaProtocol = $arguments.http_meta_protocol ?? 'http'
    const httpMetaAuthorization = $arguments.http_meta_authorization ?? ''
    const httpMetaApi = `${httpMetaProtocol}://${httpMetaHost}:${httpMetaPort}`
    const httpMetaStartDelay = parseFloat($arguments.http_meta_start_delay ?? 1500)
    const httpMetaProxyTimeout = parseFloat($arguments.http_meta_proxy_timeout ?? 5000)

    const internalProxies = []
    list.forEach((proxy, index) => {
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
          list[index]._incompatible = true
        }
      } catch (e) {
        $.error(e)
      }
    })

    $.info(`核心支持节点数: ${internalProxies.length}/${list.length}`)
    if (!internalProxies.length) return list

    if (cacheEnabled) {
      try {
        let allCached = true
        for (const proxy of internalProxies) {
          const cached = cacheGet(list[proxy._proxies_index])
          if (typeof cached === 'boolean') {
            applyResult(proxy, cached)
          } else {
            allCached = false
            break
          }
        }
        if (allCached) {
          $.info('所有节点都有有效缓存 完成')
          return list
        }
      } catch (e) {}
    }

    const httpMetaTimeout = httpMetaStartDelay + internalProxies.length * httpMetaProxyTimeout
    let httpMetaPid
    let httpMetaPorts = []
    try {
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
        internalProxies.map((proxy) => () => checkNode(proxy)),
        { concurrency }
      )
    } finally {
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

    list = list.map((p) => {
      delete p._incompatible
      return p
    })
    return list

    function applyResult(internalProxy, songzhong) {
      const original = list[internalProxy._proxies_index]
      if (!original) return
      if (songzhong && !original.name.endsWith(suffix)) {
        original.name = original.name + suffix
      }
    }

    async function checkNode(proxy) {
      const original = list[proxy._proxies_index]
      if (!original) return
      if (original.name.endsWith(suffix)) return

      const cached = cacheGet(original)
      if (typeof cached === 'boolean') {
        $.info(`[${original.name}] 使用成功缓存`)
        applyResult(proxy, cached)
        return
      }
      if (outOfTime()) return

      const index = internalProxies.indexOf(proxy)
      const proxyUrl = `http://${httpMetaHost}:${httpMetaPorts[index]}`

      let songzhong = null
      try {
        const res = await http({ proxy: proxyUrl, method: 'get', headers: HEADERS, url: YT_URL })
        const body = String(res.body || '')
        const status = parseInt(res.status || res.statusCode || 200)
        if (status === 200 && body.length > 1000) {
          if (isSongZhong(body, res.headers)) songzhong = true
          else if (body.includes('INNERTUBE_CONTEXT_GL')) songzhong = false
          else $.info(`[${original.name}] YouTube 未拿到地区，补查 google.com`)
        } else {
          $.info(`[${original.name}] YouTube 请求异常 status=${status}，补查 google.com`)
        }
      } catch (e) {
        $.error(`[${original.name}] YouTube 请求失败: ${e.message || e}，补查 google.com`)
      }

      if (songzhong === null && checkGoogle && !outOfTime()) {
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
          songzhong = isSongZhong(String(res.body || ''), res.headers)
        } catch (e) {
          $.error(`[${original.name}] google.com 也失败: ${e.message || e}，保持原名`)
        }
      }

      if (songzhong === true) $.info(`[${original.name}] 送中`)
      else if (songzhong === false) $.info(`[${original.name}] 正常`)
      if (songzhong !== null) {
        applyResult(proxy, songzhong)
        cacheSet(original, songzhong)
      }
    }
  }
}
