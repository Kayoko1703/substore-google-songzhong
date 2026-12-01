/**
 * Sub-Store Google 送中检测 + 改名脚本 · App 版
 *
 * 适用：Sub-Store App 版（Surge / Loon / Egern）
 * 不适用：Node.js Docker 版，请用同目录下的 google-songzhong-node.js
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
 *   第三方库显示美国也没用，Google 只认自己的库，这也是美国节点
 *   明明是美国 IP、却被连带送中导致 Gemini 用不了的原因。
 *
 * 效果：
 *   美国01      -> 美国01送中      （送中）
 *   日本02      -> 日本02          （正常，名字不动）
 *   新加坡03    -> 新加坡03        （检测失败超时/连不上，名字不动，不删节点）
 *
 * 用法：
 *   1. Sub-Store 里打开订阅 / 集合，加一个“脚本操作”
 *   2. 脚本类型选 Script Operator，填这个文件的远程链接：
 *      https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong-app.js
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
 *     （只有当 YouTube 那步拿不到明确地区时才补查，不会每个节点都查两次）
 *   - include_unsupported_proxy 传递给运行环境时包含官方不支持的协议，默认不包含
 *
 * 注意：
 *   - 机场是共享 IP，一个节点今天干净，明天可能被同机场别人开定位
 *     “连带送中”，要定期重跑，不是测一次就一劳永逸。
 *   - Gemini 不可用还可能是账号本身的地区问题，不只看 IP。
 */

async function operator(proxies = [], targetPlatform, context) {
  const $ = $substore
  const { isLoon, isSurge, isEgern } = $.env

  const concurrency = parseInt($arguments.concurrency || 5)
  const timeout = parseInt($arguments.timeout || 8000)
  const retries = parseInt($arguments.retries ?? 1)
  const retryDelay = parseInt($arguments.retry_delay || 1000)
  const suffix = $arguments.suffix || '送中'
  const checkGoogle = String($arguments.check_google ?? 'true') !== 'false'
  const target = isLoon ? 'Loon' : isEgern ? 'Egern' : isSurge ? 'Surge' : undefined

  if (!isLoon && !isSurge && !isEgern) {
    throw new Error('这个文件只支持 Sub-Store App 版（Surge/Loon/Egern），Node.js 版请用 google-songzhong-node.js')
  }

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

  await executeAsyncTasks(
    proxies.map((proxy) => () => check(proxy)),
    { concurrency }
  )
  return proxies

  // 判断一页 HTML 是不是 Google 眼里的 CN / HK
  function isSongZhong(body, headers) {
    const text = String(body || '')
    if (!text) return false
    if (text.includes('www.google.cn')) return true
    if (text.includes('google.com.hk')) return true
    // YouTube 内嵌的地区字段：INNERTUBE_CONTEXT_GL
    const gl = text.match(/"INNERTUBE_CONTEXT_GL"\s*:\s*"([^"]+)"/)
    if (gl && (gl[1] === 'CN' || gl[1] === 'HK')) return true
    // google.com 直查时，响应头被重定向到 .hk 也算
    const loc = String((headers && (headers.location || headers.Location)) || '')
    if (loc.includes('google.com.hk') || loc.includes('google.cn')) return true
    return false
  }

  async function check(proxy) {
    // 已经标过的跳过，不重复加
    if (proxy.name.endsWith(suffix)) return

    let node
    try {
      if (isEgern) {
        node = JSON.stringify(
          ProxyUtils.produce([proxy], target, 'internal', {
            'include-unsupported-proxy': $arguments.include_unsupported_proxy,
          })[0]
        )
      } else {
        node = ProxyUtils.produce([proxy], target, undefined, {
          'include-unsupported-proxy': $arguments.include_unsupported_proxy,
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

    // 1) 主查：YouTube Premium（Google 系，最能代表 Google 的 GeoIP 判断）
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
        // 拿到明确地区字段且不是 CN/HK，就是干净，不用再查 google.com
        if (body.includes('INNERTUBE_CONTEXT_GL')) {
          $.info(`[${proxy.name}] 正常`)
          return
        }
        // 页面异常（没拿到地区字段），往下走补查 google.com
        $.info(`[${proxy.name}] YouTube 未拿到地区，补查 google.com`)
      } else {
        $.info(`[${proxy.name}] YouTube 请求异常 status=${status}，补查 google.com`)
      }
    } catch (e) {
      $.error(`[${proxy.name}] YouTube 请求失败: ${e.message || e}，补查 google.com`)
    }

    // 2) 补查：google.com 直查（只有上一步不明确时才跑）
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
      const body = String(res.body || '')
      if (isSongZhong(body, res.headers)) {
        proxy.name = proxy.name + suffix
        $.info(`[${proxy.name}] 送中（google.com 判 CN/HK）`)
      } else {
        $.info(`[${proxy.name}] 正常（google.com 未判 CN/HK）`)
      }
    } catch (e) {
      // 两次都失败：不改名、不删除，留着下次再测
      $.error(`[${proxy.name}] google.com 也失败: ${e.message || e}，保持原名`)
    }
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
