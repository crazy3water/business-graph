"""下单域的数据形状。"""
from dataclasses import dataclass, field
from enum import Enum


class OrderStatus(str, Enum):
    NEW = "已报"
    FILLED = "已成"
    CANCELLED = "已撤"


@dataclass
class Order:
    order_id: str
    symbol: str
    side: str
    price: float
    quantity: int
    status: OrderStatus = OrderStatus.NEW
    tags: list[str] = field(default_factory=list)
