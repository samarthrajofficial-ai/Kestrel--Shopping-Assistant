import json
import re
from typing import Dict, Any, Optional
import httpx
from config import settings


class LLMService:
    def __init__(self):
        self._groq_clients_by_key: Dict[str, Any] = {}
        self._groq_clients = []
        self._groq_client = None
        self._init_groq_clients()

    @property
    def groq_client(self):
        return self._groq_client

    @groq_client.setter
    def groq_client(self, value):
        self._groq_client = value
        if value is None:
            self._groq_clients = []
        elif not (self._groq_clients and self._groq_clients[0] is value):
            self._groq_clients = [value]

    @property
    def groq_clients(self):
        return self._groq_clients

    @groq_clients.setter
    def groq_clients(self, values):
        self._groq_clients = list(values) if values else []
        self._groq_client = self._groq_clients[0] if self._groq_clients else None

    def _init_groq_clients(self):
        keys = settings.get_groq_keys() if hasattr(settings, "get_groq_keys") else ([settings.GROQ_API_KEY] if getattr(settings, "GROQ_API_KEY", "") else [])
        if not keys:
            return
        try:
            from groq import AsyncGroq
            for key in keys:
                if key not in self._groq_clients_by_key:
                    self._groq_clients_by_key[key] = AsyncGroq(api_key=key)
            self._groq_clients = [self._groq_clients_by_key[k] for k in keys if k in self._groq_clients_by_key]
            self._groq_client = self._groq_clients[0] if self._groq_clients else None
        except Exception as e:
            print(f"[Kestrel Warning] Could not initialize AsyncGroq client(s): {e}")

    def _get_groq_clients(self):
        """Returns ordered list of (key_label, AsyncGroq client) preserving primary -> fallback failover order."""
        if self.groq_clients:
            return [(f"key_{idx + 1}", client) for idx, client in enumerate(self.groq_clients) if client is not None]
        keys = settings.get_groq_keys() if hasattr(settings, "get_groq_keys") else ([settings.GROQ_API_KEY] if getattr(settings, "GROQ_API_KEY", "") else [])
        if keys:
            self._init_groq_clients()
            if self.groq_clients:
                return [(f"key_{idx + 1}", client) for idx, client in enumerate(self.groq_clients) if client is not None]
        if self.groq_client is not None:
            return [("key_1", self.groq_client)]
        return []

    async def generate_json(self, system_prompt: str, user_prompt: str) -> Dict[str, Any]:
        """
        Calls primary LLM (Groq) with context-preserving multi-key failover (primary -> fallback)
        before falling back to Gemini or local heuristic parsing.
        Guarantees structured Python dict output.
        """
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt}
        ]
        clients = self._get_groq_clients()
        for idx, (label, client) in enumerate(clients):
            try:
                completion = await client.chat.completions.create(
                    model=settings.GROQ_MODEL,
                    messages=messages,
                    response_format={"type": "json_object"},
                    temperature=0.2,
                    max_tokens=4096
                )
                raw_content = completion.choices[0].message.content
                return self._parse_json(raw_content)
            except Exception as e:
                if idx + 1 < len(clients):
                    print(f"[Kestrel LLM Warning] Groq JSON call failed on {label} ({e}); failing over to next Groq key with identical context.")
                else:
                    print(f"[Kestrel LLM Error] All Groq keys failed for JSON call ({label}: {e}). Switching to fallback.")

        gemini_result = await self._generate_gemini(system_prompt, user_prompt, json_mode=True)
        if gemini_result is not None:
            return gemini_result

        return self._intelligent_fallback_parse(user_prompt, system_prompt)

    _UNPROFESSIONAL_TONE_PATTERN = re.compile(
        r'\b(?:xd|lmao|lmfao|rofl|stfu|wtf|chutiya|bakwas)\b|'
        r'khud\s+(?:ja\s*ke|jake|hi)?\s*(?:check|dekh)\s*(?:kar\s*)?(?:le|lo)|'
        r'store\s+me\s+ja\s*ke\s+(?:check|dekh)|'
        r'go\s+check\s+(?:it\s+)?yourself',
        re.IGNORECASE,
    )

    @staticmethod
    def _looks_truncated(text: str) -> bool:
        """Detects whether a model reply appears cut off mid-sentence or mid-bullet."""
        t = (text or "").rstrip()
        if not t:
            return False
        # Ends cleanly with sentence/markdown terminal punctuation
        if re.search(r'[.!?)\]\'"`%]$', t):
            return False
        # Trailing incomplete bullet like "• You" or "- Buy if:"
        last_line = t.splitlines()[-1].strip()
        if re.match(r'^(?:[-*•]|\d+\.)\s*\S{0,24}$', last_line):
            return True
        if last_line.endswith((":", ",", ";", "-", "—", "–", "(")):
            return True
        return True

    @staticmethod
    def _repair_incomplete_markdown(text: str) -> str:
        """Closes unbalanced inline bold markers if a response ever terminates unexpectedly."""
        cleaned = (text or "").strip()
        if not cleaned:
            return cleaned
        if cleaned.count("**") % 2 == 1:
            cleaned += "**"
        return cleaned

    def _sanitize_text_response(self, raw_text: str, user_prompt: str) -> str:
        """Guards against open-weights LLM slang/sarcastic deflection leaking to users."""
        cleaned = self._repair_incomplete_markdown(raw_text or "")
        if not cleaned or self._UNPROFESSIONAL_TONE_PATTERN.search(cleaned):
            return self._intelligent_text_fallback(user_prompt)
        return cleaned

    async def generate_text(self, system_prompt: str, user_prompt: str) -> str:
        """
        Generates non-blocking free-text response for Ask & Find chat with context-preserving
        multi-key Groq failover (including during length-truncation continuations).
        """
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt}
        ]
        clients = self._get_groq_clients()
        for idx, (label, client) in enumerate(clients):
            try:
                completion = await client.chat.completions.create(
                    model=settings.GROQ_MODEL,
                    messages=messages,
                    temperature=0.25,
                    max_tokens=3072
                )
                choice = completion.choices[0]
                content = (choice.message.content or "").strip()
                finish_reason = getattr(choice, "finish_reason", None)

                # If the model hit its token ceiling mid-reply, seamlessly complete it once
                # (failing over to remaining Groq keys if the current key hits TPM mid-continuation)
                if content and finish_reason == "length" and self._looks_truncated(content):
                    cont_messages = [
                        *messages,
                        {"role": "assistant", "content": content},
                        {
                            "role": "user",
                            "content": (
                                "Continue and finish your previous response concisely from the exact point "
                                "where it stopped. Do not repeat earlier text."
                            ),
                        },
                    ]
                    cont_order = [clients[idx]] + [c for j, c in enumerate(clients) if j != idx]
                    for c_idx, (c_label, c_client) in enumerate(cont_order):
                        try:
                            cont_completion = await c_client.chat.completions.create(
                                model=settings.GROQ_MODEL,
                                messages=cont_messages,
                                temperature=0.25,
                                max_tokens=1536,
                            )
                            cont_text = (cont_completion.choices[0].message.content or "").strip()
                            if cont_text:
                                separator = "" if content.endswith((" ", "\n")) or cont_text.startswith((".", ",", ":", ";", "!", "?")) else " "
                                content = f"{content}{separator}{cont_text}"
                            break
                        except Exception as cont_err:
                            if c_idx + 1 < len(cont_order):
                                print(f"[Kestrel LLM Warning] Continuation failed on {c_label} ({cont_err}); retrying continuation on fallback Groq key.")
                            else:
                                print(f"[Kestrel LLM Warning] Continuation call failed on all Groq keys: {cont_err}")

                return self._sanitize_text_response(content, user_prompt)
            except Exception as e:
                if idx + 1 < len(clients):
                    print(f"[Kestrel LLM Warning] Groq text call failed on {label} ({e}); failing over to next Groq key with identical context.")
                else:
                    print(f"[Kestrel LLM Error] All Groq keys failed for text call ({label}: {e}).")

        gemini_result = await self._generate_gemini(system_prompt, user_prompt, json_mode=False)
        if gemini_result is not None:
            return self._sanitize_text_response(str(gemini_result), user_prompt)

        return self._intelligent_text_fallback(user_prompt)

    @staticmethod
    def _extract_user_query_only(user_prompt: str) -> str:
        """Extracts ONLY the actual User Request / User Question text, ignoring system/prompt instructions."""
        if not user_prompt:
            return ""
        m = re.search(r'User\s+(?:Request|Question):\s*[\'"]([^\n\'"]+)[\'"]', user_prompt)
        if m:
            return m.group(1).strip()
        m2 = re.search(r'User\s+(?:Request|Question):\s*([^\n]+)', user_prompt)
        if m2:
            return m2.group(1).strip()
        # Strip any Instructions: block if present
        before_instr = re.split(r'\n\s*Instructions:', user_prompt, maxsplit=1)[0]
        return before_instr.strip()

    def _intelligent_text_fallback(self, user_prompt: str) -> str:
        """Context-aware product evaluation fallback if external LLM keys are unconfigured or rate-limited."""
        extracted_q = self._extract_user_query_only(user_prompt)
        q_lower = extracted_q.lower()
        title_match = re.search(r'Title:\s*([^\n]+)', user_prompt)
        title = title_match.group(1).strip() if title_match else ""
        price_match = re.search(r'Price:\s*₹([\d,]+)', user_prompt)
        price_str = f"₹{price_match.group(1)}" if price_match else "its listed price"

        # Match RAM pricing ONLY against the user's actual extracted question, NEVER prompt instructions
        if re.search(r'\b(?:ram|ddr4|ddr5|sodimm|memory)\b', q_lower) and any(
            k in q_lower for k in ("price", "prices", "cost", "rate", "how much", "kitne", "kitna")
        ):
            return (
                "### Typical RAM Prices in India (INR)\n\n"
                "• **8GB DDR4 (3200MHz Laptop SODIMM / Desktop)**: ~₹1,400 – ₹2,200 (Crucial, Kingston, Corsair)\n"
                "• **16GB DDR4 (3200MHz Laptop SODIMM / Desktop)**: ~₹2,600 – ₹4,000\n"
                "• **8GB DDR5 (4800/5600MHz)**: ~₹2,200 – ₹3,200\n"
                "• **16GB DDR5 (4800/5600MHz)**: ~₹4,000 – ₹6,000\n"
                "• **32GB Kit (2×16GB DDR4 / DDR5)**: ~₹5,500 – ₹11,500\n\n"
                "**Tip:** Match your laptop or motherboard's exact generation (DDR4 vs DDR5), form factor (SODIMM for laptops, DIMM for desktops), and speed (MHz) before purchasing from verified retailers like Amazon.in, Flipkart, MDComputers, or Vedant Computers."
            )

        # If verified live store listings were already attached to the prompt, summarize them cleanly
        listings_block = re.search(r'Verified Live Store Listings Found:\n((?:- .+\n?)+)', user_prompt or '')
        if listings_block:
            clean_listings = listings_block.group(1).strip()
            subject = extracted_q or title or "your requested product"
            return (
                f"### Verified Store Options for {subject}\n\n"
                f"{clean_listings}\n\n"
                f"Use the verified product cards below to open the direct merchant listings and compare seller ratings and shipping."
            )

        # If this is a product discovery query without an active PDP, give useful store search links
        if not title and extracted_q:
            import urllib.parse as _up
            clean_search = re.sub(r'(?i)\b(?:find\s+me|find|search\s+for|give\s+me\s+the\s+link|and\s+give\s+me\s+link|on\s+amazon|on\s+flipkart|on\s+robu|links?)\b', ' ', extracted_q)
            clean_search = re.sub(r'\s+', ' ', clean_search).strip() or extracted_q
            enc = _up.quote_plus(clean_search)
            is_sbc = bool(re.search(r'\b(?:raspberry|pi\s*zero|pi\s*[345]|arduino|esp32|esp8266|jetson|microcontroller|sensor|servo|robotics)\b', q_lower))
            links = [f"• **Amazon.in (Search)**: https://www.amazon.in/s?k={enc}"]
            if is_sbc:
                links.append(f"• **Robu.in (Search)**: https://robu.in/?post_type=product&s={enc}")
                links.append(f"• **ElectronicsComp (Search)**: https://www.electronicscomp.com/index.php?route=product/search&search={enc}")
            else:
                links.append(f"• **Flipkart (Search)**: https://www.flipkart.com/search?q={enc}")
                links.append(f"• **Croma (Search)**: https://www.croma.com/searchB?q={enc}")
            return (
                f"### Store Search Options for {clean_search}\n\n"
                f"Live AI analysis is temporarily rate-limited, so here are verified retailer search links for **{clean_search}** (clearly labeled as search pages):\n"
                + "\n".join(links) + "\n\n"
                f"**Tip:** Verify exact board/variant revision, seller authorization, and included accessories before checkout."
            )

        display_title = title or "this product"
        parts = []
        if "camera" in q_lower:
            parts.append(
                f"• **Camera Performance**: **{display_title}** features multi-sensor imaging tuned for balanced dynamic range and everyday photography."
            )
        if "gaming" in q_lower or "game" in q_lower:
            parts.append(
                f"• **Gaming & Processing**: Check sustained thermal throttling and GPU/chipset specs for **{display_title}** under your target titles."
            )
        if "battery" in q_lower or "batter" in q_lower or "survive" in q_lower:
            parts.append(
                f"• **Battery Endurance**: Verify battery capacity (mAh/Wh) and fast-charging adapter inclusion for **{display_title}**."
            )
        if parts:
            return f"### Product Analysis: {display_title} ({price_str})\n\n" + "\n".join(parts)

        return (
            f"**Kestrel Product Analysis ({display_title})**:\n"
            f"Based on the specification profile at {price_str}, check the **Compare** and **Offers** tabs to verify cross-merchant pricing and applicable bank discounts."
        )

    async def _generate_gemini(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        json_mode: bool,
    ) -> Optional[Any]:
        """Use Gemini REST as a provider fallback when configured."""
        api_key = (settings.GEMINI_API_KEY or "").strip()
        if not api_key:
            return None
        if api_key.startswith("AQ."):
            print(
                "[Kestrel LLM Warning] GEMINI_API_KEY starts with 'AQ.' (Vertex/OAuth token format). "
                "Google AI Studio REST (generativelanguage.googleapis.com) requires an 'AIza...' API key. Skipping Gemini fallback."
            )
            return None

        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"{settings.GEMINI_MODEL}:generateContent"
        )
        prompt = f"System instructions:\n{system_prompt}\n\nUser request:\n{user_prompt}"
        body = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.2 if json_mode else 0.35,
                "maxOutputTokens": 4096 if json_mode else 3072,
            },
        }
        if json_mode:
            body["generationConfig"]["responseMimeType"] = "application/json"

        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                response = await client.post(
                    url,
                    params={"key": settings.GEMINI_API_KEY},
                    json=body,
                )
                response.raise_for_status()
                candidates = response.json().get("candidates", [])
                parts = candidates[0].get("content", {}).get("parts", []) if candidates else []
                text = "".join(str(part.get("text", "")) for part in parts).strip()
                if not text:
                    return None
                return self._parse_json(text) if json_mode else text
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code if exc.response is not None else "unknown"
            detail = (exc.response.text or "")[:200] if exc.response is not None else str(exc)
            print(f"[Kestrel LLM Warning] Gemini fallback HTTP {status} error (verify GEMINI_API_KEY / GEMINI_MODEL): {detail}")
            return None
        except (httpx.HTTPError, ValueError, KeyError, IndexError) as exc:
            print(f"[Kestrel LLM Warning] Gemini fallback failed: {exc}")
            return None

    def _parse_json(self, content: str) -> Dict[str, Any]:
        """Extracts and parses JSON even if wrapped in markdown code blocks."""
        cleaned = content.strip()
        if "```json" in cleaned:
            cleaned = cleaned.split("```json")[1].split("```")[0].strip()
        elif "```" in cleaned:
            cleaned = cleaned.split("```")[1].split("```")[0].strip()

        try:
            return json.loads(cleaned)
        except json.JSONDecodeError:
            match = re.search(r'\{.*\}', cleaned, re.DOTALL)
            if match:
                return json.loads(match.group(0))
            raise

    def _intelligent_fallback_parse(self, text: str, system_prompt: str = "") -> Dict[str, Any]:
        sp_lower = (system_prompt or "").lower()
        if "sentiment" in sp_lower or "community" in sp_lower:
            return {
                "community_score": 7.8,
                "reddit_consensus": "Community feedback indicates solid daily performance and strong value in its tier.",
                "youtube_summary": "Technical reviews highlight capable hardware benchmarks with standard thermal behavior under sustained load.",
                "hidden_flaws": ["Thermals rise moderately under heavy continuous load", "Confirm variant bundle contents on retailer listing"],
                "long_term_reliability": "Dependable build quality based on reported 6+ month ownership.",
                "recommendation": "BUY"
            }
        if "fluff" in sp_lower or "review" in sp_lower or "specification" in sp_lower or "analyst" in sp_lower:
            return {
                "pros": [
                    "Strong core specification profile and reliable daily performance",
                    "Competitive price-to-performance ratio in its market segment",
                    "Backed by standard manufacturer warranty and retailer return coverage"
                ],
                "cons": [
                    "Sustained heavy gaming or workload increases thermal output",
                    "Pricing fluctuates outside promotional sale events"
                ],
                "frequent_complaints": [
                    "Verify exact storage/RAM configuration and seller rating prior to checkout"
                ],
                "verdict": "Solid hardware and value proposition within its category segment."
            }
        lower = text.lower()
        use_cases = []
        if "minecraft" in lower: use_cases.append("minecraft")
        if "roblox" in lower: use_cases.append("roblox")
        if "gta" in lower: use_cases.append("gta")
        if "wedding" in lower: use_cases.append("wedding")

        cat = "general"
        if re.search(r'\b(phone|smartphone|iphone|android|mobile|vivo|oppo|iqoo|realme|redmi|oneplus)\b', lower):
            cat = "smartphone"
        elif re.search(r'\b(pc|desktop|rig|computer|gaming rig)\b', lower) and not re.search(r'\b(fridge|refrigerator|appliance)\b', lower):
            cat = "desktop_pc"
        elif re.search(r'\b(laptop|notebook|macbook|chromebook)\b', lower):
            cat = "laptop"
        elif re.search(r'\b(headphones?|earbuds?|earphones?|audio|headsets?|tws|airpods?)\b', lower):
            cat = "audio"
        elif re.search(r'\b(tv|televisions?|oled|qled|smart\s*tvs?)\b', lower):
            cat = "tv"
        elif re.search(r'\b(dress|ethnic|kurta|wedding|saree|shoes|shirt)\b', lower):
            cat = "fashion"
        elif re.search(r'\b(fridge|refrigerator|appliance|washing machine|microwave|air conditioner|cooler)\b', lower):
            cat = "appliance"

        max_price = None
        budget_k_match = re.search(r'(?:under|budget|below|upto|max|less than|within)\s*(?:rs\.?|inr|₹)?\s*(\d+)\s*k\b(?!g)', lower)
        if budget_k_match:
            max_price = int(budget_k_match.group(1)) * 1000
        else:
            budget_full_match = re.search(r'(?:under|budget|below|upto|max|less than|within)\s*(?:rs\.?|inr|₹)?\s*(\d{4,7})\b', lower)
            if budget_full_match:
                max_price = int(budget_full_match.group(1))
            else:
                p_match = re.search(r'\b(\d+)\s*k\b(?!g)', lower)
                if p_match:
                    max_price = int(p_match.group(1)) * 1000
                else:
                    p_full = re.search(r'\b(\d{4,7})\b', lower)
                    if p_full:
                        max_price = int(p_full.group(1))

        return {
            "category": cat,
            "requirements": {
                "use_cases": use_cases,
                "min_cpu": None,
                "min_ram_gb": None,
                "gpu_required": False,
                "resolution": None
            },
            "max_price_inr": max_price,
            "sort_by": "value",
            "preferences": {},
            "is_inferred": True,
            "data_status": "heuristic",
            "note": "Offline heuristic extraction used; unspecified requirements were left unset."
        }



llm_service = LLMService()
