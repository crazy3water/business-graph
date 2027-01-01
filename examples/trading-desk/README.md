# 交易台（示例）

一个只有四个文件的小应用，用来演示 `business-graph` 怎么看一个产品：下单 → 风控 → 成交 →
持仓查询。仓库根目录的 README 里那两张图，就是这个例子跑出来的。

```text
app/main.py                 入口：把两个路由装上
app/models.py               委托的数据形状（Order / OrderStatus）
app/api/orders.py           POST /api/orders、GET /api/orders/{order_id}
app/api/positions.py        GET /api/positions
app/services/risk.py        下单前的风控判断
app/services/trading.py     把委托变成成交
```

## 跑一遍

```bash
npm i -g business-graph @colbymchenry/codegraph

cd examples/trading-desk
codegraph init                                     # 索引代码
business-graph init --project $PWD                 # 登记这个仓库
business-graph analyze --all --project $PWD        # 读出调用链和决策点
```

## 把业务写下去

```bash
# 给入口起业务名，认领它属于哪条链，谁负责这一步
business-graph describe --project $PWD --method POST --path /api/orders \
  --title "提交委托单" --summary "校验风控后提交一笔委托。" --chain "下单" --lane "交易台"
business-graph describe --project $PWD --method GET --path "/api/orders/{order_id}" \
  --title "查询委托单" --summary "按委托号查状态。" --chain "下单" --lane "交易台"
business-graph describe --project $PWD --method GET --path /api/positions \
  --title "查询持仓" --summary "查持仓市值、占比与是否超限。" --chain "持仓查询" --lane "清算"

# 把一个分支沉淀成产品规则（每条规则都记着它是从哪一行读出来的）
business-graph confirm --project $PWD --method POST --path /api/orders \
  --decision app/services/risk.py:17 --title "单笔委托上限" \
  --statement "一次委托最多 1000 股，超过就拒单。" --kind validation
business-graph confirm --project $PWD --method POST --path /api/orders \
  --decision app/services/trading.py:18 --title "买入价上限" \
  --statement "买入委托价高于上一收盘价 5% 时拒单。" --kind business
business-graph confirm --project $PWD --method POST --path /api/orders \
  --decision app/services/risk.py:26 --title "单标的持仓上限" \
  --statement "单个标的市值不超过总资产的 20%，超过就拒单。" --kind business
business-graph confirm --project $PWD --method POST --path /api/orders \
  --decision app/services/risk.py:23 --title "总资产未知拒单" \
  --statement "总资产拿不到时不允许下单。" --kind validation
business-graph confirm --project $PWD --method POST --path /api/orders \
  --decision app/services/trading.py:29 --title "已成交不可撤" \
  --statement "已成交的委托不能撤销。" --kind business
business-graph confirm --project $PWD --method GET --path /api/positions \
  --decision app/api/positions.py:14 --title "持仓超限标记" \
  --statement "持仓超过 20% 上限时标出超限。" --kind data
```

## 把链写定，把交接写清

```bash
# 链的顺序由人写定，不由代码猜
business-graph chain create --project $PWD "下单" --title "下单" \
  --summary "从提交委托到查询委托状态。"
business-graph chain add --project $PWD "下单" POST /api/orders --at 1
business-graph chain add --project $PWD "下单" GET "/api/orders/{order_id}" --at 2

business-graph chain create --project $PWD "持仓查询" --title "持仓查询" --summary "看当前持仓和占比。"
business-graph chain add --project $PWD "持仓查询" GET /api/positions --at 1

# 两步之间交接什么、通过什么交接——代码看不出这些，得有人写
business-graph propose link --project $PWD "下单" "下单" \
  --from-method POST --from-path /api/orders \
  --to-method GET --to-path "/api/orders/{order_id}" \
  --reason "提交后返回委托号，客户端凭委托号回查状态" \
  --via "委托表 orders" --channel http --retry "不重试，失败即失败"
business-graph approve --project $PWD --all
```

## 出图

```bash
business-graph export --project $PWD --out ./bg
open bg/index.html          # Windows: start  |  Linux: xdg-open
```

图里能看到：3 个入口、2 条业务链、6 条规则（每条都带着它来自的文件和行）、10 个判断点，
以及链上那一步把什么交给了下一步。
