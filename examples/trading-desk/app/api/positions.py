"""持仓查询。"""
from fastapi import APIRouter

from app.services import risk

router = APIRouter()


@router.get("/api/positions")
def read_positions():
    holdings = []
    for symbol, value in [("600000", 120000.0)]:
        holdings.append({
            "symbol": symbol,
            "value": value,
            "weight": value / 500000.0,
            "over_limit": value / 500000.0 > risk.MAX_SYMBOL_WEIGHT,
        })
    return {"positions": holdings, "total_asset": 500000.0}
