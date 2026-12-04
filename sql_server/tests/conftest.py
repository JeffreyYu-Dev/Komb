import pytest

from harness import Harness


@pytest.fixture
async def h():
    harness = await Harness().start()
    yield harness
    await harness.stop()
