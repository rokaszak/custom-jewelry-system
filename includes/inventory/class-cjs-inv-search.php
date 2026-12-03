<?php

if (!defined('ABSPATH')) {
    exit;
}

class CJS_Inv_Search {

    const MAX_TOKENS = 6;
    const MAX_CANDIDATES = 20000;

    public static function fold($text) {
        $text = (string) $text;
        if ($text === '') {
            return '';
        }
        if (function_exists('remove_accents')) {
            $text = remove_accents($text);
        }
        return function_exists('mb_strtolower') ? mb_strtolower($text, 'UTF-8') : strtolower($text);
    }

    public static function words($text) {
        $parts = preg_split('/[^\p{L}\p{N}.,]+/u', self::fold($text));
        if (!is_array($parts)) {
            return [];
        }
        $out = [];
        foreach ($parts as $part) {
            $part = trim($part, '.,');
            if ($part === '') {
                continue;
            }
            if (preg_match('/^\d+,\d+$/', $part)) {
                $part = str_replace(',', '.', $part);
            }
            $out[] = $part;
        }
        return $out;
    }

    public static function tokens($search) {
        $words = array_slice(self::words($search), 0, self::MAX_TOKENS);
        $out = [];
        foreach ($words as $w) {
            $out[] = ['text' => $w, 'num' => self::number($w)];
        }
        return $out;
    }

    private static function number($word) {
        return preg_match('/^\d+(\.\d+)?$/', $word) ? (float) $word : null;
    }

    private static function typo_limit($len) {
        if ($len >= 8) {
            return 2;
        }
        return $len >= 5 ? 1 : 0;
    }

    public static function word_score(array $token, $word, $last) {
        $t = $token['text'];
        if ($word === $t) {
            return 3.0;
        }
        if ($token['num'] !== null) {
            $wn = self::number($word);
            if ($wn !== null && abs($wn - $token['num']) < 0.0000001) {
                return 3.0;
            }
            if ($last && $wn !== null && strpos($word, $t) === 0) {
                return 1.0;
            }
            return 0.0;
        }
        if (strpos($word, $t) === 0) {
            return 2.0;
        }
        $len = strlen($t);
        if ($len >= 3 && strpos($word, $t) !== false) {
            return 1.0;
        }
        $limit = self::typo_limit($len);
        if ($limit > 0 && self::number($word) === null) {
            if (abs(strlen($word) - $len) <= $limit && levenshtein($t, $word) <= $limit) {
                return 0.75;
            }
            if (strlen($word) > $len && (levenshtein($t, substr($word, 0, $len)) <= $limit || levenshtein($t, substr($word, 0, $len + 1)) <= $limit)) {
                return 0.5;
            }
        }
        return 0.0;
    }

    public static function score(array $tokens, array $doc) {
        if (!$tokens) {
            return 0.0;
        }
        $groups = [
            ['words' => $doc['name'], 'weight' => 1.0],
            ['words' => $doc['code'], 'weight' => 1.0],
            ['words' => $doc['values'], 'weight' => 0.8],
            ['words' => $doc['category'], 'weight' => 0.5],
        ];
        $last = count($tokens) - 1;
        $total = 0.0;
        $in_name = 0;
        foreach ($tokens as $k => $token) {
            $best = 0.0;
            $name_hit = false;
            foreach ($groups as $g => $group) {
                foreach ($group['words'] as $word) {
                    $s = self::word_score($token, $word, $k === $last) * $group['weight'];
                    if ($s > $best) {
                        $best = $s;
                    }
                    if ($g === 0 && $s > 0) {
                        $name_hit = true;
                    }
                }
            }
            if ($best <= 0) {
                return 0.0;
            }
            $total += $best;
            if ($name_hit) {
                $in_name++;
            }
        }
        if ($in_name === count($tokens)) {
            $total += 2;
        }
        $query = implode(' ', array_column($tokens, 'text'));
        $name = implode(' ', $doc['name']);
        if ($name === $query) {
            $total += 10;
        } elseif ($name !== '' && strpos($name, $query) === 0) {
            $total += 3;
        } elseif ($doc['name'] && self::word_score($tokens[0], $doc['name'][0], $last === 0) > 0) {
            $total += 1;
        }
        return $total;
    }

    public static function rank(array $rows, array $tokens) {
        if (!$tokens || !$rows) {
            return [];
        }
        $rows = array_slice($rows, 0, self::MAX_CANDIDATES);
        $docs = self::docs($rows);
        $out = [];
        foreach ($rows as $r) {
            $id = (int) $r['id'];
            $cid = (int) ($r['category_id'] ?? 0);
            $score = self::score($tokens, $docs[$id]);
            if ($score > 0) {
                $out[] = ['id' => $id, 'category_id' => $cid, 'score' => $score, 'name' => (string) ($r['name'] ?? '')];
            }
        }
        usort($out, function ($a, $b) {
            if ($a['score'] !== $b['score']) {
                return $b['score'] <=> $a['score'];
            }
            $la = function_exists('mb_strlen') ? mb_strlen($a['name']) : strlen($a['name']);
            $lb = function_exists('mb_strlen') ? mb_strlen($b['name']) : strlen($b['name']);
            if ($la !== $lb) {
                return $la <=> $lb;
            }
            $c = strcasecmp($a['name'], $b['name']);
            return $c !== 0 ? $c : $a['id'] <=> $b['id'];
        });
        return $out;
    }

    public static function docs(array $rows) {
        $values = self::value_words(array_map(function ($r) { return (int) $r['id']; }, $rows));
        $categories = [];
        $out = [];
        foreach ($rows as $r) {
            $id = (int) $r['id'];
            $cid = (int) ($r['category_id'] ?? 0);
            if (!isset($categories[$cid])) {
                $categories[$cid] = self::words((string) ($r['category_name'] ?? ''));
            }
            $out[$id] = [
                'name' => self::words((string) ($r['name'] ?? '')),
                'code' => self::code_words((string) ($r['code'] ?? '')),
                'values' => $values[$id] ?? [],
                'category' => $categories[$cid],
            ];
        }
        return $out;
    }

    private static function code_words($code) {
        $code = trim($code);
        if ($code === '') {
            return [];
        }
        $words = self::words($code);
        $whole = self::fold($code);
        if (!in_array($whole, $words, true)) {
            $words[] = $whole;
        }
        return $words;
    }

    private static function value_words(array $ids) {
        global $wpdb;
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
        $out = [];
        if (!$ids) {
            return $out;
        }
        $v = CJS_Inv_DB::t('item_values');
        $ch = CJS_Inv_DB::t('field_choices');
        foreach (array_chunk($ids, 1000) as $chunk) {
            $rows = $wpdb->get_results("SELECT v.item_id, v.value_text, v.value_number, v.unit_id, ch.label FROM $v v LEFT JOIN $ch ch ON ch.id = v.choice_id WHERE v.item_id IN (" . CJS_Inv_DB::ids_in($chunk) . ')', ARRAY_A) ?: [];
            foreach ($rows as $r) {
                $parts = [];
                if ($r['label'] !== null && $r['label'] !== '') {
                    $parts[] = $r['label'];
                }
                if ($r['value_text'] !== null && $r['value_text'] !== '') {
                    $parts[] = $r['value_text'];
                }
                if ($r['value_number'] !== null && $r['value_number'] !== '') {
                    $parts[] = CJS_Inv_DB::fmt($r['value_number']);
                    if ($r['unit_id'] !== null) {
                        $parts[] = CJS_Inv_Catalog::unit_label((int) $r['unit_id']);
                    }
                }
                if (!$parts) {
                    continue;
                }
                $iid = (int) $r['item_id'];
                foreach (self::words(implode(' ', $parts)) as $w) {
                    $out[$iid][] = $w;
                }
            }
        }
        foreach ($out as $iid => $words) {
            $out[$iid] = array_values(array_unique($words));
        }
        return $out;
    }
}
