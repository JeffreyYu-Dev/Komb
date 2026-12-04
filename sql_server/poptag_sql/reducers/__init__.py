"""Importing this registers every reducer."""

from . import chat, game, lobby  # noqa: F401
from .registry import REDUCERS, ArgError, ReducerDef, decode_args  # noqa: F401
