/**
 * Google 送中检测（Sub-Store）· 只测美国节点
 *
 * 批量检测订阅里的全部美国节点，只查 Gemini。送中的节点，名字最后加“送中”。
 * 直接请求 https://gemini.google.com/，页里取国家码（subs-check 同款）：
 * 国家码是 CHN / HKG / MAC 等即送中，USA 即干净。
 * App 版（Surge / Loon / Egern）和 Node.js 版共用，自动识别。
 *
 * 参数
 * - [concurrency] 并发数 默认 10
 * - [timeout] 超时（毫秒）默认 3000
 * - [retries] 重试次数 默认 0
 * - [retry_delay] 重试延时（毫秒）默认 500
 * - [suffix] 追加的后缀 默认 送中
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
  const maxTime = parseInt($arguments.max_time || 15000)
  const cacheTtlMs = parseInt($arguments.cache_ttl_hours || 6) * 3600 * 1000
  const cache = typeof scriptResourceCache !== 'undefined' ? scriptResourceCache : null
  const cacheEnabled = cache && String($arguments.cache ?? 'true') !== 'false'
  const includeUnsupportedProxy = $arguments.include_unsupported_proxy
  const outOfTime = () => Date.now() - startedAt > maxTime
  const GEMINI_RE = /,2,1,200,"([A-Z]{3})"/
  const GEMINI_BLOCKED = new Set(['CHN', 'HKG', 'MAC', 'RUS', 'BLR', 'CUB', 'IRN', 'PRK', 'SYR'])

  const GEMINI_URL = 'https://gemini.google.com/'
  const HEADERS = {
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'accept-language': 'en-US,en;q=0.9',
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

  // Gemini 页里取国家码（subs-check 同款正则），两版共用
  // 没取到码返回 null：不下结论，名字不动
  function parseGemini(body) {
    const m = String(body || '').match(GEMINI_RE)
    if (!m) return null
    return { code: m[1], songzhong: GEMINI_BLOCKED.has(m[1]) }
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

      try {
        const res = await http({
          method: 'get',
          headers: HEADERS,
          url: GEMINI_URL,
          'policy-descriptor': node,
          node,
        })
        const body = String(res.body || '')
        const status = parseInt(res.status || res.statusCode || 200)
        if (status === 200 && body.length > 1000) {
          const r = parseGemini(body)
          if (r) {
            cacheSet(proxy, r.songzhong)
            if (r.songzhong) {
              proxy.name = proxy.name + suffix
              $.info(`[${proxy.name}] 送中（Gemini 国家码 ${r.code}）`)
            } else {
              $.info(`[${proxy.name}] 正常（Gemini 国家码 ${r.code}）`)
            }
          } else {
            $.info(`[${proxy.name}] Gemini 未拿到国家码，保持原名`)
          }
        } else {
          $.info(`[${proxy.name}] Gemini 请求异常 status=${status}，保持原名`)
        }
      } catch (e) {
        $.error(`[${proxy.name}] Gemini 请求失败: ${e.message || e}，保持原名`)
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
      let code = ''
      try {
        const res = await http({ proxy: proxyUrl, method: 'get', headers: HEADERS, url: GEMINI_URL })
        const body = String(res.body || '')
        const status = parseInt(res.status || res.statusCode || 200)
        if (status === 200 && body.length > 1000) {
          const r = parseGemini(body)
          if (r) {
            songzhong = r.songzhong
            code = r.code
          } else {
            $.info(`[${original.name}] Gemini 未拿到国家码，保持原名`)
          }
        } else {
          $.info(`[${original.name}] Gemini 请求异常 status=${status}，保持原名`)
        }
      } catch (e) {
        $.error(`[${original.name}] Gemini 请求失败: ${e.message || e}，保持原名`)
      }

      if (songzhong === true) $.info(`[${original.name}] 送中（Gemini 国家码 ${code}）`)
      else if (songzhong === false) $.info(`[${original.name}] 正常（Gemini 国家码 ${code}）`)
      if (songzhong !== null) {
        applyResult(proxy, songzhong)
        cacheSet(original, songzhong)
      }
    }
  }
}
