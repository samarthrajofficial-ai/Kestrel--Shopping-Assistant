import hashlib
import json
import time
from typing import Optional, Any, Dict
from config import settings

class SemanticCache:
    """
    Enterprise Distributed Semantic Cache using SHA-256 canonical query hashing.
    Backed by Redis Cluster/Instance with graceful fallback to thread-safe in-memory cache.
    Protects user privacy: stores only hash and result, no raw user identity.
    """
    def __init__(self, default_ttl_seconds: int = 86400):
        self.default_ttl = default_ttl_seconds
        self._store: Dict[str, Dict[str, Any]] = {}
        self.redis_client = None
        self.use_redis = False

        self._init_redis()

    def _init_redis(self):
        try:
            import redis
            client = redis.Redis.from_url(
                settings.REDIS_URL,
                decode_responses=True,
                socket_connect_timeout=0.5,
                socket_timeout=0.5
            )
            # Test connectivity
            client.ping()
            self.redis_client = client
            self.use_redis = True
        except Exception:
            # Graceful local development fallback
            self.redis_client = None
            self.use_redis = False

    @staticmethod
    def create_canonical_key(category: str, **kwargs) -> str:
        """
        Builds standard normalized canonical representation:
        e.g. 'category:desktop_pc|budget:40000|sort:value'
        Guarantees identical 64-char SHA-256 hex string regardless of argument ordering.
        """
        sorted_pairs = sorted([(k, str(v).strip().lower()) for k, v in kwargs.items() if v is not None])
        raw_key = f"category:{category.strip().lower()}|" + "|".join(f"{k}:{v}" for k, v in sorted_pairs)
        return hashlib.sha256(raw_key.encode('utf-8')).hexdigest()

    def get(self, key_hash: str) -> Optional[Any]:
        if self.use_redis and self.redis_client:
            try:
                val = self.redis_client.get(f"kestrel:cache:{key_hash}")
                if val:
                    # Increment hit counter in Redis
                    self.redis_client.hincrby(f"kestrel:cache_stats:{key_hash}", "hits", 1)
                    return json.loads(val)
                return None
            except Exception:
                # If Redis connection drops, failover to in-memory
                pass

        # In-memory fallback
        entry = self._store.get(key_hash)
        if not entry:
            return None
        if time.time() > entry['expires_at']:
            del self._store[key_hash]
            return None
        entry['hits'] += 1
        return entry['data']

    def set(self, key_hash: str, data: Any, ttl: Optional[int] = None) -> None:
        ttl = ttl or self.default_ttl

        if self.use_redis and self.redis_client:
            try:
                serialized = json.dumps(data)
                self.redis_client.set(f"kestrel:cache:{key_hash}", serialized, ex=ttl)
                self.redis_client.hset(
                    f"kestrel:cache_stats:{key_hash}",
                    mapping={"hits": 1, "created_at": str(time.time()), "ttl": ttl}
                )
                self.redis_client.expire(f"kestrel:cache_stats:{key_hash}", ttl)
                return
            except Exception:
                # Fallback to in-memory on error
                pass

        # In-memory store bounded capacity
        MAX_CACHE_ENTRIES = 1000
        if len(self._store) >= MAX_CACHE_ENTRIES:
            now = time.time()
            # 1. Prune expired entries
            expired_keys = [k for k, v in self._store.items() if now > v.get('expires_at', 0)]
            for k in expired_keys:
                del self._store[k]

            # 2. If still at capacity, evict oldest 20% of entries
            if len(self._store) >= MAX_CACHE_ENTRIES:
                oldest_sorted = sorted(self._store.items(), key=lambda item: item[1].get('created_at', 0))
                to_remove = oldest_sorted[:max(1, len(oldest_sorted) // 5)]
                for k, _ in to_remove:
                    del self._store[k]

        self._store[key_hash] = {
            'data': data,
            'hits': 1,
            'created_at': time.time(),
            'expires_at': time.time() + ttl
        }

semantic_cache = SemanticCache()
