"""交易台。"""
from fastapi import FastAPI

from app.api import orders, positions

app = FastAPI(title="交易台")
app.include_router(orders.router)
app.include_router(positions.router)
