"""下单与撤单。"""
from fastapi import APIRouter, HTTPException

from app.services.trading import cancel_order, place_order

router = APIRouter()


@router.post("/api/orders")
def create_order(payload: dict):
    try:
        order = place_order(
            symbol=payload["symbol"],
            side=payload["side"],
            price=float(payload["price"]),
            quantity=int(payload["quantity"]),
            total_asset=float(payload.get("total_asset", 0)),
        )
    except KeyError as error:
        raise HTTPException(status_code=422, detail=f"缺少字段 {error.args[0]}")
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return {"order_id": order.order_id, "status": order.status.value}


@router.get("/api/orders/{order_id}")
def read_order(order_id: str):
    return {"order_id": order_id, "status": "已成"}
