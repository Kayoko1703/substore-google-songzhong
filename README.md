# Sub-Store Google 送中检测

给 Sub-Store 用的节点检测脚本：**只检查 Google 那边认不认这个节点**，送中的节点在名字最后加 `送中`。

不限地区，所有节点都查。美国节点明明是美国 IP、却被连带送中导致 Gemini 用不了，就是这个脚本要抓的情况。

## 检测原理

不查 ip-api / ipinfo 等第三方库，Google 只认自己的 GeoIP 库，第三方显示美国也没用。

用每个节点自己去请求 `https://www.youtube.com/premium`，返回页里出现 `www.google.cn`，说明 Google 已把这个出口 IP 标记成中国大陆，就是“送中”。同时判 HK：Google 把 IP 判成 HK（`google.com.hk` / `GL=HK`）时 Gemini 同样不可用，也一起标。

这个判断抄自 [lmc999 / RegionRestrictionCheck](https://github.com/lmc999/RegionRestrictionCheck) 的 YouTube Premium 检测。拿不到明确地区时，再补查一次 `https://www.google.com/`。

效果：

| 检测前 | 检测后 | 说明 |
| --- | --- | --- |
| 美国01 | 美国01送中 | 送中 |
| 日本02 | 日本02 | 正常，名字不动 |
| 新加坡03 | 新加坡03 | 检测失败（超时 / 连不上），名字不动，不删节点 |

## 文件

| 文件 | 适用 |
| --- | --- |
| `check/google-songzhong-app.js` | Sub-Store **App 版**（Surge / Loon / Egern，iPhone 上用的就是这个） |
| `check/google-songzhong-node.js` | Sub-Store **Node.js 版**（Docker / 服务器自建） |

两个文件逻辑一样，只是走节点的机制不同：App 版用 `policy-descriptor` 让请求走该节点，Node.js 版用 HTTP META 把每个节点映射成本地代理端口再请求。**不要混用**，App 版放 Node.js 里会报错，反过来也一样。

## 用法

### App 版

1. Sub-Store 里打开你的订阅 / 集合，加一个“脚本操作”
2. 脚本类型选 Script Operator，填远程链接：

```
https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong-app.js
```

也可以把文件全文粘贴进去。

### Node.js 版

同上，链接换成：

```
https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong-node.js
```

### 参数

链接后面加 `#参数`，可不加，用默认就行，例如：

```
https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong-app.js#concurrency=5&timeout=8000&retries=1&suffix=送中
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `concurrency` | `5` | 并发数。别设太高，Google 会限流 / 弹验证 |
| `timeout` | `8000` | 单个节点超时（毫秒） |
| `retries` | `1` | 失败重试次数 |
| `retry_delay` | `1000` | 重试延时（毫秒） |
| `suffix` | `送中` | 追加的后缀 |
| `check_google` | `true` | YouTube 拿不到明确地区时，是否补查 google.com |
| `cache` | `false` | Node.js 版才有。开缓存后重复跑会直接用上次结果，想每次重测就别开 |
| `include_unsupported_proxy` | 不填 | 包含官方不支持的协议 |
| `http_meta_host` / `http_meta_port` / `http_meta_protocol` / `http_meta_authorization` | `127.0.0.1:9876` / `http` | Node.js 版 HTTP META 服务地址 |
| `http_meta_start_delay` | `3000` | Node.js 版 HTTP META 启动后等待（毫秒） |
| `http_meta_proxy_timeout` | `10000` | Node.js 版每个节点耗时预算（毫秒） |

## 注意

- 机场是共享 IP，一个节点今天干净，明天可能被同机场别人开定位“连带送中”，要定期重跑，不是测一次就一劳永逸。
- 检测失败的节点不改名、不删除，留着下次再测。
- 已经标过 `送中` 的节点不会重复加后缀。
- Gemini 不可用还可能是账号本身的地区问题，不只看 IP，IP 干净但账号判 CN 也一样打不开。

## 致谢

- 检测逻辑：[lmc999 / RegionRestrictionCheck](https://github.com/lmc999/RegionRestrictionCheck)
- Sub-Store 脚本结构参考：[xream / scripts](https://github.com/xream/scripts) 的 `check/geo.js` 与 `check/http_meta_geo.js`

## License

MIT
