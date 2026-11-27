# 冷湖天文 · 观星（网页版静态产物）

这个仓库只放**构建好的静态文件**，不放源码。

- 站点：https://star.lenghu.top
- 由 `c:\stargazer\scripts\build-web.js` 生成
- 源码仓库：https://github.com/AhuiZhao/stargazer

## 为什么单独一个仓库

主仓库有 262MB 的 `www/` 源数据 + Android/桌面打包产物，
推上去会超出单文件限制，构建也慢。这里只放**最终产物**，
Cloudflare Pages 直接接管这个目录，零构建、秒发布。

## 更新方式

在主仓库执行：

```powershell
node scripts\build-web.js          # 重新构建
node scripts\sync-gh-pages.js      # 同步到本仓库并推送
```
