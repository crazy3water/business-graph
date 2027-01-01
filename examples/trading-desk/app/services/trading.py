"""把委托变成成交。"""
from app.models import Order, OrderStatus
from app.services import risk

PRICE_LIMIT_RATIO = 0.05           # 委托价相对上一收盘价的浮动上限


def last_close(symbol: str) -> float:
    return 10.0


def place_order(symbol: str, side: str, price: float, quantity: int, total_asset: float = 0.0) -> Order:
    quantity_check = risk.check_quantity(quantity)
    if not quantity_check.allowed:
        raise ValueError(quantity_check.reason)

    close = last_close(symbol)
    if side == "buy" and price > close * (1 + PRICE_LIMIT_RATIO):
        raise ValueError(f"委托价高于上一收盘价 {PRICE_LIMIT_RATIO:.0%}，不接受")

    weight_check = risk.check_position_weight(price * quantity, total_asset)
    if not weight_check.allowed:
        raise ValueError(weight_check.reason)

    return Order(order_id="O-1", symbol=symbol, side=side, price=price, quantity=quantity)


def cancel_order(order: Order) -> Order:
    if order.status == OrderStatus.FILLED:
        raise ValueError("已成交的委托不能撤销")
    order.status = OrderStatus.CANCELLED
    return order
