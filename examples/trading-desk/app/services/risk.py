"""下单前的风控判断。"""
from dataclasses import dataclass

MAX_SYMBOL_WEIGHT = 0.20          # 单个标的市值占总资产的上限
MAX_ORDER_QUANTITY = 1000         # 一次委托的股数上限


@dataclass
class RiskResult:
    allowed: bool
    reason: str = ""


def check_quantity(quantity: int) -> RiskResult:
    if quantity <= 0:
        return RiskResult(False, "委托股数必须为正")
    if quantity > MAX_ORDER_QUANTITY:
        return RiskResult(False, f"单笔委托不得超过 {MAX_ORDER_QUANTITY} 股")
    return RiskResult(True)


def check_position_weight(symbol_value: float, total_asset: float) -> RiskResult:
    if total_asset <= 0:
        return RiskResult(False, "总资产未知，不能下单")
    weight = symbol_value / total_asset
    if weight > MAX_SYMBOL_WEIGHT:
        return RiskResult(False, f"该标的占比 {weight:.1%}，超过 {MAX_SYMBOL_WEIGHT:.0%} 上限")
    return RiskResult(True)
