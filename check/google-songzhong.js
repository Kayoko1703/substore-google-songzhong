/**
 * Sub-Store Google 送中检测 + 改名脚本 · 合并版（一个链接，自动识别版本）
 *
 * 一个链接，两种环境都能用，Sub-Store 会自己判断：
 *   - App 版（Surge / Loon / Egern）：走 policy-descriptor，让请求走该节点
 *   - Node.js 版（Docker / 服务器自建）：走 HTTP META，把每个节点映射成本地代理端口再请求
 *
 * 只用这一个链接，不用再分 App / Node.js 两个：
 *   https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong.js
 *
 * 做什么：
 *   批量检测订阅里的全部节点，不是只测你当前正在用的那一个。
 *   Sub-Store 把订阅 / 集合里的所有节点一起传进来，脚本逐个拿每个节点
 *   自己去发请求、逐个判断、逐个改名，你当前连着哪个节点不影响结果。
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
 * 效果：
 *   美国01      -> 美国01送中      （送中）
 *   日本02      -> 日本02          （正常，名字不动）
 *   新加坡03    -> 新加坡03        （检测失败超时/连不上，名字不动，不删节点）
 *
 * 用法：
 *   1. Sub-Store 里打开你要测的那个订阅（或集合），在它的节点操作里加一个“脚本操作”
 *      —— 挂在订阅上，测的就是这个订阅里的全部节点
 *   2. 脚本类型选 Script Operator，填上面那个链接就行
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
 *     （只有当 YouTube 那步拿不到明确地区时才补查，不会每个节点都查两次）
 *   - cache=true/false 是否用缓存，默认 false（Node.js 版有效）
 *   - include_unsupported_proxy 包含官方不支持的协议，默认不包含
 *   - http_meta_host / http_meta_port / http_meta_protocol / http_meta_authorization
 *     Node.js 版 HTTP META 服务地址，默认 http://127.0.0.1:9876
 *   - http_meta_start_delay Node.js 版 HTTP META 启动后等待（毫秒），默认 3000
 *   - http_meta_proxy_timeout Node.js 版每个节点耗时预算（毫秒），默认 10000
 *
 * 注意：
 *   - 机场是共享 IP，一个节点今天干净，明天可能被同机场别人开定位
 *     “连带送中”，要定期重跑，不是测一次就一劳永逸。
 *   - Gemini 不可用还可能是账号本身的地区问题，不只看 IP。
 */

async function operator(proxies = [], targetPlatform, context) {
  const $ = $substore
  const { isLoon, isSurge, isNode, isEgern } = $.env || {}

  const concurrency = parseInt($arguments.concurrency || 5)
  const timeout = parseInt($arguments.timeout || 8000)
  const retries = parseInt($arguments.retries ?? 1)
  const retryDelay = parseInt($arguments.retry_delay || 1000)
  const suffix = $arguments.suffix || '送中'
  const checkGoogle = String($arguments.check_google ?? 'true') !== 'false'
  const includeUnsupportedProxy = $arguments.include_unsupported_proxy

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
            proxy.name = proxy.name + suffix
            $.info(`[${proxy.name}] 送中（YouTube Premium 含 www.google.cn / GL=CN-HK）`)
            return
          }
          if (body.includes('INNERTUBE_CONTEXT_GL')) {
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

      // 2) 补查：google.com（只有上一步不明确时才跑）
      if (!checkGoogle) return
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
        if (isSongZhong(String(res.body || ''), res.headers)) {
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
    const cache = typeof scriptResourceCache !== 'undefined' ? scriptResourceCache : null
    const cacheEnabled = Boolean($arguments.cache && cache)
    const httpMetaHost = $arguments.http_meta_host ?? '127.0.0.1'
    const httpMetaPort = $arguments.http_meta_port ?? 9876
    const httpMetaProtocol = $arguments.http_meta_protocol ?? 'http'
    const httpMetaAuthorization = $arguments.http_meta_authorization ?? ''
    const httpMetaApi = `${httpMetaProtocol}://${httpMetaHost}:${httpMetaPort}`
    const httpMetaStartDelay = parseFloat($arguments.http_meta_start_delay ?? 3000)
    const httpMetaProxyTimeout = parseFloat($arguments.http_meta_proxy_timeout ?? 10000)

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
          const cached = cache.get(getCacheId(proxy))
          if (cached && typeof cached.songzhong === 'boolean') {
            applyResult(proxy, cached.songzhong)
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

    function getCacheId(proxy) {
      return `google-songzhong:${JSON.stringify(
        Object.fromEntries(
          Object.entries(proxy).filter(([key]) => !/^(collectionName|subName|id|_.*)$/i.test(key))
        )
      )}`
    }

    async function checkNode(proxy) {
      const original = list[proxy._proxies_index]
      if (!original) return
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
          songzhong = isSongZhong(String(res.body || ''), res.headers)
        } catch (e) {
          $.error(`[${original.name}] google.com 也失败: ${e.message || e}，保持原名`)
        }
      }

      if (songzhong === true) $.info(`[${original.name}] 送中`)
      else if (songzhong === false) $.info(`[${original.name}] 正常`)
      if (songzhong !== null) {
        applyResult(proxy, songzhong)
        if (cacheEnabled) {
          try {
            cache.set(id, { songzhong })
          } catch (e) {}
        }
      }
    }
  }
}
