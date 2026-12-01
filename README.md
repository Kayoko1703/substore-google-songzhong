# Sub-Store Google 送中检测

只测美国节点。批量检测订阅里的全部美国节点，只查 Gemini。送中的节点，名字最后加 `送中`。

检测方法：用每个节点直接请求 `https://aistudio.google.com/`，看它跳到哪：跳到 `/welcome` 就是干净，跳到 `/docs/available-regions` 就是送中。跳转响应正文 0 字节，不用下载大页面，不用登录、不用 key。没结论的节点不改名。默认只测名字含「美国」或「玫瑰」的节点，其他直接跳过。

## 用法

Sub-Store 打开订阅，在节点操作里加脚本操作，填：

```
https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong.js
```

raw 打不开就用这个（jsDelivr 镜像，内容一样）：

```
https://cdn.jsdelivr.net/gh/Kayoko1703/substore-google-songzhong@main/check/google-songzhong.js
```

App 版（Surge / Loon / Egern）和 Node.js 版共用这一个链接，自动识别。

80 个节点以内，默认设置一次能跑完。拉订阅一般只有几秒到 20 秒的超时，Surge 最严只有 5 秒，所以默认开缓存（6 小时）：第一次跑完，之后拉订阅直接用缓存，不再现测。

## 预热

缓存过期前要有人先跑一次，不然拉订阅时又得现测。开定时处理订阅：

- Surge 模块版：模块参数里设 `produce` 开启，`produce_cronexp` 填 `0 */2 * * *`（每 2 小时），`produce_sub` 填订阅名（`name`，不是显示名，多个用 `,` 隔开），组合订阅填 `produce_col`
- Docker / Node.js 版：加环境变量 `SUB_STORE_PRODUCE_CRON=0 */2 * * *,sub,订阅名`，重启容器

预热间隔要小于缓存有效期（默认 6 小时），每 2 小时跑一次就不会断。

## 参数

链接后面加 `#参数`，可不加：

```
https://raw.githubusercontent.com/Kayoko1703/substore-google-songzhong/main/check/google-songzhong.js#concurrency=10&timeout=8000&retries=0&suffix=送中
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `concurrency` | `10` | 并发数 |
| `timeout` | `8000` | 超时（毫秒） |
| `name_filter` | `美国,玫瑰` | 只测名字含这些词的节点，逗号分隔，留空则测全部 |
| `retries` | `0` | 重试次数 |
| `retry_delay` | `500` | 重试延时（毫秒） |
| `suffix` | `送中` | 追加的后缀 |
| `check_google` | `false` | YouTube 拿不到地区时，是否补查 google.com |
| `cache` | `true` | 是否用缓存 |
| `cache_ttl_hours` | `6` | 缓存有效期（小时） |
| `max_time` | `15000` | 总耗时上限（毫秒），超了剩下的节点留着下次测 |
| `http_meta_host` / `http_meta_port` / `http_meta_protocol` / `http_meta_authorization` | `127.0.0.1:9876` / `http` | Node.js 版 HTTP META 地址 |
| `http_meta_start_delay` | `1500` | Node.js 版 HTTP META 启动等待（毫秒） |
| `http_meta_proxy_timeout` | `5000` | Node.js 版每个节点耗时预算（毫秒） |

MIT License
