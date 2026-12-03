<?php

if (!defined('ABSPATH')) {
    exit;
}

class CJS_Inv_Needs {

    const EPS = 0.00005;
    const MAX_BATCH = 300;
    const MATCH_LIMIT = 200;

    private static $ready = null;
    private static $busy = false;

    public static function init() {
        add_filter('cjs_inv_schema', [__CLASS__, 'schema_filter'], 10, 1);
        add_filter('cjs_inv_needs_check', [__CLASS__, 'check_filter'], 10, 2);
        add_filter('cjs_inv_needs_create', [__CLASS__, 'create_filter'], 10, 2);
        add_filter('cjs_inv_items_all', [__CLASS__, 'items_all_filter'], 10, 1);
    }

    public static function items_all_filter($default) {
        try {
            global $wpdb;
            $rows = $wpdb->get_results('SELECT i.id, i.category_id, i.name, i.per_piece, i.unit_id FROM ' . CJS_Inv_DB::t('items') . ' i WHERE i.archived = 0 ORDER BY i.category_id, i.name, i.id LIMIT 5000', ARRAY_A);
            $out = [];
            foreach ((array) $rows as $r) {
                $out[] = [
                    'id' => (int) $r['id'],
                    'category_id' => (int) $r['category_id'],
                    'name' => (string) $r['name'],
                    'per_piece' => !empty($r['per_piece']),
                    'unit' => (int) $r['unit_id'] > 0 ? (string) CJS_Inv_Catalog::unit_label((int) $r['unit_id']) : '',
                ];
            }
            return $out;
        } catch (Throwable $e) {
            return is_array($default) ? $default : [];
        }
    }

    public static function ready() {
        global $wpdb;
        if (self::$ready !== true) {
            $table = CJS_Inv_DB::t('needs');
            $suppress = $wpdb->suppress_errors(true);
            try {
                self::$ready = $wpdb->get_var($wpdb->prepare('SHOW TABLES LIKE %s', $table)) === $table;
            } catch (Throwable $e) {
                self::$ready = false;
            }
            $wpdb->suppress_errors($suppress);
        }
        return self::$ready;
    }

    public static function schema_filter($default) {
        try {
            global $wpdb;
            $schema = CJS_Inv_Catalog::schema(false);
            $units = CJS_Inv_Catalog::units();
            $tracked = [];
            foreach ($schema['categories'] as $cat) {
                if (!empty($cat['has_fineness'])) {
                    $tracked[] = (int) $cat['id'];
                }
            }
            $metals = [];
            $prabas = [];
            if ($tracked) {
                $rows = $wpdb->get_results('SELECT i.category_id, ' . CJS_Inv_Metals::sql('i') . ' AS metal, i.praba FROM ' . CJS_Inv_DB::t('items') . ' i WHERE i.archived = 0 AND i.category_id IN (' . CJS_Inv_DB::ids_in($tracked) . ') ORDER BY i.id ASC', ARRAY_A) ?: [];
                foreach ($rows as $r) {
                    $cid = (int) $r['category_id'];
                    $name = CJS_Inv_Metals::clean($r['metal']);
                    if ($name !== '') {
                        $metals[$cid][CJS_Inv_Metals::key($name)] = $name;
                    }
                    $p = CJS_Inv_Flow::clean_praba($r['praba']);
                    if ($p !== null) {
                        $prabas[$cid][(string) $p] = (float) $p;
                    }
                }
            }
            $ranges = [];
            $range_rows = $wpdb->get_results('SELECT v.field_id, v.unit_id, MIN(v.value_number) AS lo, MAX(v.value_number) AS hi FROM ' . CJS_Inv_DB::t('item_values') . ' v INNER JOIN ' . CJS_Inv_DB::t('items') . ' i ON i.id = v.item_id WHERE i.archived = 0 AND v.value_number IS NOT NULL GROUP BY v.field_id, v.unit_id', ARRAY_A);
            foreach ((array) $range_rows as $r) {
                $ranges[(int) $r['field_id']][] = ['unit_id' => (int) $r['unit_id'], 'min' => (float) $r['lo'], 'max' => (float) $r['hi']];
            }
            $out = [];
            foreach ($schema['categories'] as $cat) {
                $cid = (int) $cat['id'];
                $fields = [];
                foreach ((array) ($cat['fields'] ?? []) as $f) {
                    $choices = [];
                    foreach ((array) ($f['choices'] ?? []) as $ch) {
                        if (!empty($ch['archived'])) {
                            continue;
                        }
                        $choices[] = ['id' => (int) $ch['id'], 'label' => (string) $ch['label']];
                    }
                    $field_units = [];
                    foreach ((array) ($f['unit_ids'] ?? []) as $uid) {
                        if (isset($units[(int) $uid])) {
                            $field_units[] = ['id' => (int) $uid, 'label' => (string) $units[(int) $uid]['label']];
                        }
                    }
                    $fields[] = [
                        'id' => (int) $f['id'],
                        'name' => (string) $f['name'],
                        'type' => in_array($f['type'], ['select', 'number', 'text'], true) ? $f['type'] : 'text',
                        'required' => !empty($f['required']),
                        'is_size' => !empty($f['is_size']),
                        'choices' => $choices,
                        'units' => $field_units,
                        'ranges' => $ranges[(int) $f['id']] ?? [],
                    ];
                }
                $cat_prabas = array_values($prabas[$cid] ?? []);
                sort($cat_prabas);
                $out[] = [
                    'id' => $cid,
                    'name' => (string) $cat['name'],
                    'slug' => (string) $cat['slug'],
                    'unit' => ['id' => (int) $cat['unit_id'], 'label' => (string) CJS_Inv_Catalog::unit_label((int) $cat['unit_id'])],
                    'has_fineness' => !empty($cat['has_fineness']),
                    'per_piece' => !empty($cat['per_piece']),
                    'metals' => array_values($metals[$cid] ?? []),
                    'prabas' => $cat_prabas,
                    'fields' => $fields,
                ];
            }
            return ['categories' => $out];
        } catch (Throwable $e) {
            error_log('CJS inventory schema filter failed: ' . $e->getMessage());
            return $default;
        }
    }

    private static function text($value, $max) {
        return is_scalar($value) ? mb_substr(trim(sanitize_text_field((string) $value)), 0, $max) : '';
    }

    public static function clean($need) {
        if (!is_array($need)) {
            return null;
        }
        $cid = absint(is_scalar($need['category_id'] ?? null) ? $need['category_id'] : 0);
        $cat = $cid ? CJS_Inv_Catalog::category($cid) : null;
        if (!$cat) {
            return null;
        }
        $by_id = [];
        foreach (CJS_Inv_Catalog::fields_for_category($cid) as $f) {
            $by_id[(int) $f['id']] = $f;
        }
        $fields = [];
        foreach ((isset($need['fields']) && is_array($need['fields']) ? $need['fields'] : []) as $fid => $cond) {
            $fid = absint($fid);
            if (!isset($by_id[$fid])) {
                continue;
            }
            $type = (string) $by_id[$fid]['type'];
            $clean = null;
            if (is_array($cond)) {
                if ($type === 'select') {
                    $choice = absint(is_scalar($cond['choice_id'] ?? null) ? $cond['choice_id'] : 0);
                    $label = self::text($cond['label'] ?? '', 191);
                    if ($choice) {
                        $clean = ['choice_id' => $choice];
                    } elseif ($label !== '') {
                        $clean = ['label' => $label];
                    }
                } elseif ($type === 'number') {
                    $min = CJS_Inv_DB::num($cond['min'] ?? null);
                    $max = CJS_Inv_DB::num($cond['max'] ?? null);
                    if ($min !== null || $max !== null) {
                        $min = $min ?? $max;
                        $max = $max ?? $min;
                        if ($max < $min) {
                            [$min, $max] = [$max, $min];
                        }
                        $clean = ['min' => (float) $min, 'max' => (float) $max, 'unit_id' => absint(is_scalar($cond['unit_id'] ?? null) ? $cond['unit_id'] : 0)];
                    }
                } else {
                    $text = self::text($cond['text'] ?? '', 255);
                    if ($text !== '') {
                        $clean = ['text' => $text];
                    }
                }
            }
            $fields[$fid] = $clean ?? ['impossible' => true];
        }
        ksort($fields);
        $label = self::text($need['label'] ?? '', 255);
        if ($label === '') {
            $label = self::describe($cid, $fields);
        }
        if ($label === '') {
            $label = (string) $cat['name'];
        }
        return ['category_id' => $cid, 'label' => mb_substr($label, 0, 255), 'fields' => $fields];
    }

    private static function choice_label($choice_id) {
        global $wpdb;
        return (string) $wpdb->get_var($wpdb->prepare('SELECT label FROM ' . CJS_Inv_DB::t('field_choices') . ' WHERE id = %d', $choice_id));
    }

    private static function choice_by_label($field_id, $label) {
        global $wpdb;
        return (int) $wpdb->get_var($wpdb->prepare('SELECT id FROM ' . CJS_Inv_DB::t('field_choices') . ' WHERE field_id = %d AND LOWER(label) = LOWER(%s) ORDER BY archived ASC, id ASC LIMIT 1', $field_id, $label));
    }

    public static function cond_text(array $cond) {
        if (isset($cond['choice_id'])) {
            return self::choice_label((int) $cond['choice_id']);
        }
        if (isset($cond['label'])) {
            return (string) $cond['label'];
        }
        if (isset($cond['min'])) {
            $unit = !empty($cond['unit_id']) ? CJS_Inv_Catalog::unit_label((int) $cond['unit_id']) : '';
            $range = abs((float) $cond['max'] - (float) $cond['min']) < self::EPS ? CJS_Inv_DB::fmt($cond['min']) : CJS_Inv_DB::fmt($cond['min']) . ' - ' . CJS_Inv_DB::fmt($cond['max']);
            return trim($range . ' ' . $unit);
        }
        if (isset($cond['text'])) {
            return (string) $cond['text'];
        }
        return '';
    }

    public static function describe($category_id, array $fields) {
        $parts = [];
        foreach (CJS_Inv_Catalog::fields_for_category((int) $category_id) as $f) {
            $fid = (int) $f['id'];
            if (!isset($fields[$fid])) {
                continue;
            }
            $t = self::cond_text($fields[$fid]);
            if ($t !== '') {
                $parts[] = $t;
            }
        }
        return implode(' · ', $parts);
    }

    public static function is_range(array $cond) {
        return isset($cond['min']) && abs((float) $cond['max'] - (float) $cond['min']) >= self::EPS;
    }

    public static function creatable(array $need) {
        $cid = (int) $need['category_id'];
        $cat = CJS_Inv_Catalog::category($cid);
        if (!$cat || (int) $cat['per_piece'] === 1 || (int) $cat['archived'] === 1 || CJS_Inv_Metals::tracked($cid)) {
            return false;
        }
        foreach ($need['fields'] as $cond) {
            if (!empty($cond['impossible']) || self::is_range($cond)) {
                return false;
            }
        }
        return true;
    }

    public static function match(array $need, $limit = self::MATCH_LIMIT) {
        global $wpdb;
        $cid = (int) ($need['category_id'] ?? 0);
        if ($cid <= 0 || CJS_Inv_Metals::tracked($cid)) {
            return [];
        }
        $i = CJS_Inv_DB::t('items');
        $v = CJS_Inv_DB::t('item_values');
        $d = CJS_Inv_DB::t('demands');
        $where = [$wpdb->prepare('i.category_id = %d AND i.archived = 0', $cid)];
        foreach ((array) ($need['fields'] ?? []) as $fid => $cond) {
            $fid = (int) $fid;
            if (!is_array($cond) || !empty($cond['impossible'])) {
                return [];
            }
            if (isset($cond['choice_id'])) {
                $c = $wpdb->prepare('v.choice_id = %d', (int) $cond['choice_id']);
            } elseif (isset($cond['label'])) {
                $choice = self::choice_by_label($fid, (string) $cond['label']);
                if (!$choice) {
                    return [];
                }
                $c = $wpdb->prepare('v.choice_id = %d', $choice);
            } elseif (isset($cond['min'])) {
                $c = $wpdb->prepare('v.value_number >= %f AND v.value_number <= %f', (float) $cond['min'] - self::EPS, (float) $cond['max'] + self::EPS);
                if (!empty($cond['unit_id'])) {
                    $c .= $wpdb->prepare(' AND v.unit_id = %d', (int) $cond['unit_id']);
                }
            } elseif (isset($cond['text'])) {
                $c = $wpdb->prepare('LOWER(v.value_text) = LOWER(%s)', (string) $cond['text']);
            } else {
                continue;
            }
            $where[] = "EXISTS (SELECT 1 FROM $v v WHERE v.item_id = i.id AND v.field_id = $fid AND $c)";
        }
        $waiting = "COALESCE((SELECT SUM(w.qty - w.qty_allocated) FROM $d w WHERE w.item_id = i.id AND w.state = 'open' AND w.qty_allocated < w.qty), 0)";
        return $wpdb->get_results("SELECT i.*, (i.qty_on_hand - i.qty_reserved - $waiting) AS avail FROM $i i WHERE " . implode(' AND ', $where) . ' ORDER BY avail DESC, i.id ASC LIMIT ' . max(1, (int) $limit), ARRAY_A) ?: [];
    }

    public static function has_range(array $need) {
        foreach ((array) ($need['fields'] ?? []) as $cond) {
            if (is_array($cond) && self::is_range($cond)) {
                return true;
            }
        }
        return false;
    }

    public static function pick(array $need, $order_id = 0) {
        if (self::has_range($need)) {
            return null;
        }
        foreach (self::match($need) as $r) {
            if ((int) $r['per_piece'] !== 1) {
                return $r;
            }
            if ((float) $r['avail'] > self::EPS && ((int) $order_id <= 0 || CJS_Inv_Flow::may_auto_assign(['item_id' => (int) $r['id'], 'order_id' => (int) $order_id]))) {
                return $r;
            }
        }
        return null;
    }

    public static function row($id) {
        global $wpdb;
        if (!self::ready()) {
            return null;
        }
        return $wpdb->get_row($wpdb->prepare('SELECT * FROM ' . CJS_Inv_DB::t('needs') . ' WHERE id = %d', $id), ARRAY_A);
    }

    public static function need_of(array $row) {
        $fields = json_decode((string) ($row['conditions'] ?? ''), true);
        return ['category_id' => (int) $row['category_id'], 'label' => (string) $row['label'], 'fields' => is_array($fields) ? $fields : []];
    }

    public static function order_open($order_id) {
        $status = CJS_Inv_Demands::order_status_fast((int) $order_id);
        return $status !== '' && $status !== 'completed' && !in_array($status, CJS_Inv_Demands::CLOSED_STATUSES, true);
    }

    public static function create($order_id, $order_item_id, array $need, $qty, array $opts = []) {
        if (!self::ready()) {
            throw new RuntimeException('The needs table is missing.');
        }
        $cat = CJS_Inv_Catalog::category((int) $need['category_id']);
        $qty = (float) CJS_Inv_DB::num($qty);
        if (!$cat || $qty <= 0 || absint($order_id) <= 0) {
            return 0;
        }
        $scope = ($opts['scope'] ?? 'product') === 'order' ? 'order' : 'product';
        $id = CJS_Inv_DB::insert('needs', [
            'order_id' => absint($order_id),
            'order_item_id' => $scope === 'product' && $order_item_id ? absint($order_item_id) : null,
            'category_id' => (int) $need['category_id'],
            'conditions' => wp_json_encode((object) ($need['fields'] ?? [])),
            'label' => mb_substr((string) ($need['label'] ?? ''), 0, 255),
            'qty' => $qty,
            'unit_id' => (int) $cat['unit_id'],
            'scope' => $scope,
            'state' => 'open',
            'auto_match' => self::has_range($need) ? 0 : 1,
            'source' => sanitize_key($opts['source'] ?? 'manual'),
            'source_ref' => isset($opts['source_ref']) ? mb_substr((string) $opts['source_ref'], 0, 100) : null,
            'note' => isset($opts['note']) && $opts['note'] !== '' ? sanitize_textarea_field((string) $opts['note']) : null,
            'created_by' => get_current_user_id(),
            'created_at' => CJS_Inv_DB::now(),
            'updated_at' => CJS_Inv_DB::now(),
        ]);
        if (empty($opts['skip_bind'])) {
            self::try_bind($id, !empty($opts['reserve']));
        }
        return $id;
    }

    public static function try_bind($need_id, $reserve = true) {
        $row = self::row($need_id);
        if (!$row || $row['state'] !== 'open' || !self::order_open((int) $row['order_id'])) {
            return 0;
        }
        $item = self::pick(self::need_of($row), (int) $row['order_id']);
        if (!$item) {
            return 0;
        }
        return self::bind_row($row, (int) $item['id'], $reserve);
    }

    private static function bind_row(array $row, $item_id, $reserve) {
        $item_id = (int) $item_id;
        $order_id = (int) $row['order_id'];
        $demand_id = CJS_Inv_DB::transaction(function () use ($row, $item_id, $order_id) {
            $demand_id = CJS_Inv_Demands::insert($order_id, $row['order_item_id'] ? (int) $row['order_item_id'] : null, $item_id, (float) $row['qty'], [
                'source' => $row['source'],
                'source_ref' => $row['source_ref'],
                'note' => $row['note'],
            ]);
            CJS_Inv_DB::update('needs', ['state' => 'bound', 'demand_id' => (int) $demand_id, 'updated_at' => CJS_Inv_DB::now()], ['id' => (int) $row['id']]);
            return (int) $demand_id;
        });
        if ($reserve) {
            if (CJS_Inv_Flow::rules($item_id)['auto_assign']) {
                CJS_Inv_Demands::reserve_pending([$item_id]);
            }
            $demand = CJS_Inv_Demands::row($demand_id);
            if ($demand) {
                CJS_Inv_Flow::settle_line($demand, CJS_Inv_Flow::order_status_key($order_id));
            }
            CJS_Inv_Demands::close_order_discrepancy($order_id);
        }
        return $demand_id;
    }

    public static function bind_manual($need_id, $item_id) {
        $row = self::row($need_id);
        if (!$row || $row['state'] === 'removed') {
            return new WP_Error('cjs_not_found', __('Inventory line not found.', 'custom-jewelry-system'), ['status' => 404]);
        }
        $item_id = absint($item_id);
        if ($row['state'] === 'bound') {
            $demand = $row['demand_id'] ? CJS_Inv_Demands::row((int) $row['demand_id']) : null;
            if ($demand && $demand['state'] !== 'cancelled' && (int) $demand['item_id'] === $item_id) {
                return (int) $demand['id'];
            }
            return new WP_Error('cjs_invalid', __('This line already has an item.', 'custom-jewelry-system'));
        }
        $order = wc_get_order((int) $row['order_id']);
        if (!$order) {
            return new WP_Error('cjs_not_found', __('Order not found.', 'custom-jewelry-system'));
        }
        if (in_array($order->get_status(), CJS_Inv_Demands::CLOSED_STATUSES, true)) {
            return new WP_Error('cjs_invalid', __('Inventory cannot be added to a cancelled or refunded order.', 'custom-jewelry-system'));
        }
        if ($order->get_status() === 'completed') {
            return new WP_Error('cjs_invalid', __('This order is completed in WooCommerce, its inventory is final.', 'custom-jewelry-system'));
        }
        $item = $item_id ? CJS_Inv_Catalog::item_row($item_id) : null;
        if (!$item || (int) $item['archived'] === 1) {
            return new WP_Error('cjs_invalid', __('Item not found.', 'custom-jewelry-system'));
        }
        if (CJS_Inv_Metals::of_item($item)) {
            return new WP_Error('cjs_invalid', __('Pick an item that is not weighed by praba. Add metal with the Add button.', 'custom-jewelry-system'));
        }
        try {
            return self::bind_row($row, $item_id, true);
        } catch (CJS_Inv_Exception $e) {
            return $e->error;
        }
    }

    public static function remove($need_id) {
        $row = self::row($need_id);
        if (!$row || $row['state'] !== 'open') {
            return new WP_Error('cjs_not_found', __('Inventory line not found.', 'custom-jewelry-system'), ['status' => 404]);
        }
        CJS_Inv_DB::update('needs', ['state' => 'removed', 'updated_at' => CJS_Inv_DB::now()], ['id' => (int) $row['id']]);
        return true;
    }

    public static function restore($need_id) {
        $row = self::row($need_id);
        if (!$row || $row['state'] !== 'removed') {
            return new WP_Error('cjs_not_found', __('Inventory line not found.', 'custom-jewelry-system'), ['status' => 404]);
        }
        CJS_Inv_DB::update('needs', ['state' => 'open', 'auto_match' => 0, 'updated_at' => CJS_Inv_DB::now()], ['id' => (int) $row['id']]);
        return true;
    }

    public static function reopen_from_demand($demand_id) {
        global $wpdb;
        if (!self::ready()) {
            return new WP_Error('cjs_not_found', __('Inventory line not found.', 'custom-jewelry-system'), ['status' => 404]);
        }
        $row = $wpdb->get_row($wpdb->prepare('SELECT * FROM ' . CJS_Inv_DB::t('needs') . " WHERE demand_id = %d AND state = 'bound' ORDER BY id DESC LIMIT 1", $demand_id), ARRAY_A);
        if (!$row) {
            return new WP_Error('cjs_not_found', __('Inventory line not found.', 'custom-jewelry-system'), ['status' => 404]);
        }
        $removed = CJS_Inv_Demands::remove_demand((int) $demand_id, __('Turned back into an open need', 'custom-jewelry-system'));
        if (is_wp_error($removed)) {
            return $removed;
        }
        CJS_Inv_DB::update('needs', ['state' => 'open', 'demand_id' => null, 'auto_match' => 0, 'updated_at' => CJS_Inv_DB::now()], ['id' => (int) $row['id']]);
        return (int) $row['id'];
    }

    public static function open_count() {
        global $wpdb;
        try {
            if (!self::ready()) {
                return 0;
            }
            $count = 0;
            $open = [];
            foreach ($wpdb->get_col('SELECT order_id FROM ' . CJS_Inv_DB::t('needs') . " WHERE state = 'open'") ?: [] as $oid) {
                $oid = (int) $oid;
                if (!isset($open[$oid])) {
                    $open[$oid] = self::order_open($oid);
                }
                if ($open[$oid]) {
                    $count++;
                }
            }
            return $count;
        } catch (Throwable $e) {
            error_log('CJS open needs count failed: ' . $e->getMessage());
            return 0;
        }
    }

    public static function match_open(array $category_ids = []) {
        global $wpdb;
        if (self::$busy || !self::ready()) {
            return [];
        }
        self::$busy = true;
        $bound = [];
        try {
            $where = "state = 'open' AND auto_match = 1";
            $category_ids = array_values(array_unique(array_filter(array_map('absint', $category_ids))));
            if ($category_ids) {
                $where .= ' AND category_id IN (' . CJS_Inv_DB::ids_in($category_ids) . ')';
            }
            $rows = $wpdb->get_results('SELECT * FROM ' . CJS_Inv_DB::t('needs') . " WHERE $where ORDER BY created_at ASC, id ASC LIMIT 200", ARRAY_A) ?: [];
            $open = [];
            foreach ($rows as $row) {
                $oid = (int) $row['order_id'];
                if (!isset($open[$oid])) {
                    $open[$oid] = self::order_open($oid);
                }
                if (!$open[$oid]) {
                    continue;
                }
                try {
                    $item = self::pick(self::need_of($row), $oid);
                    if ($item) {
                        self::bind_row($row, (int) $item['id'], true);
                        $bound[] = (int) $item['id'];
                    }
                } catch (Throwable $e) {
                    error_log('CJS need ' . (int) $row['id'] . ' could not be bound: ' . $e->getMessage());
                }
            }
        } catch (Throwable $e) {
            error_log('CJS open needs matching failed: ' . $e->getMessage());
        }
        self::$busy = false;
        return array_values(array_unique($bound));
    }

    public static function retry_order($order_id) {
        global $wpdb;
        try {
            if (self::$busy || !self::ready()) {
                return;
            }
            $ids = $wpdb->get_col($wpdb->prepare('SELECT id FROM ' . CJS_Inv_DB::t('needs') . " WHERE order_id = %d AND state = 'open' AND auto_match = 1 ORDER BY id", (int) $order_id)) ?: [];
            foreach ($ids as $id) {
                try {
                    self::try_bind((int) $id, true);
                } catch (Throwable $e) {
                    error_log('CJS need ' . (int) $id . ' could not be bound: ' . $e->getMessage());
                }
            }
        } catch (Throwable $e) {
            error_log('CJS open needs retry failed for order ' . (int) $order_id . ': ' . $e->getMessage());
        }
    }

    public static function after_stock(array $item_ids = []) {
        global $wpdb;
        try {
            if (self::$busy || !self::ready()) {
                return;
            }
            if (!(int) $wpdb->get_var('SELECT COUNT(*) FROM ' . CJS_Inv_DB::t('needs') . " WHERE state = 'open' AND auto_match = 1")) {
                return;
            }
            $item_ids = array_values(array_unique(array_filter(array_map('absint', $item_ids))));
            $cats = [];
            if ($item_ids) {
                $cats = array_map('intval', $wpdb->get_col('SELECT DISTINCT category_id FROM ' . CJS_Inv_DB::t('items') . ' WHERE id IN (' . CJS_Inv_DB::ids_in($item_ids) . ')') ?: []);
                if (!$cats) {
                    return;
                }
            }
            self::match_open($cats);
        } catch (Throwable $e) {
            error_log('CJS open needs check failed: ' . $e->getMessage());
        }
    }

    public static function after_item_saved($item_id) {
        try {
            if (self::$busy || !self::ready()) {
                return;
            }
            $item = CJS_Inv_Catalog::item_row((int) $item_id);
            if ($item) {
                self::after_stock([(int) $item['id']]);
            }
        } catch (Throwable $e) {
            error_log('CJS open needs check failed: ' . $e->getMessage());
        }
    }

    private static function prefill(array $need) {
        $out = [];
        foreach ($need['fields'] as $fid => $cond) {
            $fid = (int) $fid;
            if (!is_array($cond)) {
                continue;
            }
            if (isset($cond['choice_id'])) {
                $out[$fid] = ['choice_id' => (int) $cond['choice_id']];
            } elseif (isset($cond['label'])) {
                $choice = self::choice_by_label($fid, (string) $cond['label']);
                if ($choice) {
                    $out[$fid] = ['choice_id' => $choice];
                }
            } elseif (isset($cond['min'])) {
                $exact = !self::is_range($cond);
                if ($exact || !empty($cond['unit_id'])) {
                    $out[$fid] = ['value_number' => $exact ? CJS_Inv_DB::fmt($cond['min']) : '', 'unit_id' => (int) $cond['unit_id']];
                }
            } elseif (isset($cond['text'])) {
                $out[$fid] = ['value_text' => (string) $cond['text']];
            }
        }
        return (object) $out;
    }

    public static function payload(array $row) {
        $need = self::need_of($row);
        $in_stock = 0;
        $in_stock_qty = 0.0;
        foreach (self::match($need, 50) as $m) {
            if ((float) $m['avail'] > self::EPS) {
                $in_stock++;
                $in_stock_qty += (float) $m['avail'];
            }
        }
        $cat = CJS_Inv_Catalog::category((int) $row['category_id']);
        $details = [];
        foreach (CJS_Inv_Catalog::fields_for_category((int) $row['category_id']) as $f) {
            $fid = (int) $f['id'];
            if (!isset($need['fields'][$fid]) || !is_array($need['fields'][$fid])) {
                continue;
            }
            $t = self::cond_text($need['fields'][$fid]);
            if ($t !== '') {
                $details[] = ['field_id' => $fid, 'name' => (string) $f['name'], 'text' => $t];
            }
        }
        return [
            'id' => (int) $row['id'],
            'order_id' => (int) $row['order_id'],
            'order_item_id' => $row['order_item_id'] !== null ? (int) $row['order_item_id'] : null,
            'category_id' => (int) $row['category_id'],
            'category' => $cat ? (string) $cat['name'] : '',
            'label' => (string) $row['label'],
            'qty' => (float) $row['qty'],
            'unit' => (string) CJS_Inv_Catalog::unit_label((int) $row['unit_id']),
            'scope' => (string) $row['scope'],
            'source' => (string) $row['source'],
            'note' => $row['note'],
            'auto_match' => (int) $row['auto_match'] === 1,
            'details' => $details,
            'prefill' => self::prefill($need),
            'in_stock' => $in_stock,
            'in_stock_qty' => round($in_stock_qty, 6),
            'created_at' => $row['created_at'],
        ];
    }

    public static function for_order($order_id) {
        global $wpdb;
        if (!self::ready()) {
            return [];
        }
        try {
            $rows = $wpdb->get_results($wpdb->prepare('SELECT * FROM ' . CJS_Inv_DB::t('needs') . " WHERE order_id = %d AND state = 'open' ORDER BY order_item_id IS NULL, order_item_id, id", (int) $order_id), ARRAY_A) ?: [];
            return array_map([__CLASS__, 'payload'], $rows);
        } catch (Throwable $e) {
            error_log('CJS open needs list failed: ' . $e->getMessage());
            return [];
        }
    }

    public static function open_for_orders(array $order_ids) {
        global $wpdb;
        $order_ids = array_values(array_unique(array_filter(array_map('absint', $order_ids))));
        if (!$order_ids || !self::ready()) {
            return [];
        }
        try {
            return $wpdb->get_results('SELECT * FROM ' . CJS_Inv_DB::t('needs') . " WHERE state = 'open' AND order_id IN (" . CJS_Inv_DB::ids_in($order_ids) . ') ORDER BY order_id, order_item_id IS NULL, order_item_id, id', ARRAY_A) ?: [];
        } catch (Throwable $e) {
            error_log('CJS open needs list failed: ' . $e->getMessage());
            return [];
        }
    }

    public static function bound_map(array $demand_ids) {
        global $wpdb;
        $demand_ids = array_values(array_unique(array_filter(array_map('absint', $demand_ids))));
        if (!$demand_ids || !self::ready()) {
            return [];
        }
        $out = [];
        try {
            $rows = $wpdb->get_results('SELECT id, demand_id FROM ' . CJS_Inv_DB::t('needs') . " WHERE state = 'bound' AND demand_id IN (" . CJS_Inv_DB::ids_in($demand_ids) . ')', ARRAY_A) ?: [];
            foreach ($rows as $r) {
                $out[(int) $r['demand_id']] = (int) $r['id'];
            }
        } catch (Throwable $e) {
            error_log('CJS bound needs lookup failed: ' . $e->getMessage());
        }
        return $out;
    }

    public static function check_filter($default, $needs = []) {
        try {
            if (!is_array($needs)) {
                return $default;
            }
            $results = [];
            $creatable = true;
            foreach (array_slice(array_values($needs), 0, self::MAX_BATCH) as $raw) {
                $need = self::clean($raw);
                if (!$need) {
                    $results[] = ['count' => 0, 'best' => null];
                    $creatable = false;
                    continue;
                }
                if (!self::creatable($need)) {
                    $creatable = false;
                }
                $rows = self::match($need);
                $best = $rows ? $rows[0] : null;
                $results[] = [
                    'count' => count($rows),
                    'best' => $best ? ['id' => (int) $best['id'], 'name' => (string) $best['name'], 'free' => (float) $best['qty_on_hand'] - (float) $best['qty_reserved']] : null,
                ];
            }
            return ['results' => $results, 'creatable' => $creatable];
        } catch (Throwable $e) {
            error_log('CJS needs check failed: ' . $e->getMessage());
            return $default;
        }
    }

    private static function item_values_of(array $need) {
        $values = [];
        foreach ($need['fields'] as $fid => $cond) {
            if (isset($cond['choice_id'])) {
                $values[(int) $fid] = ['choice_id' => (int) $cond['choice_id']];
            } elseif (isset($cond['label'])) {
                $values[(int) $fid] = ['label' => (string) $cond['label']];
            } elseif (isset($cond['min'])) {
                $values[(int) $fid] = ['value_number' => (float) $cond['min'], 'unit_id' => (int) $cond['unit_id']];
            } elseif (isset($cond['text'])) {
                $values[(int) $fid] = ['value_text' => (string) $cond['text']];
            }
        }
        return $values;
    }

    public static function create_filter($default, $needs = []) {
        global $wpdb;
        try {
            if (!is_array($needs) || !CJS_API::can()) {
                return $default;
            }
            $created = 0;
            $failed = 0;
            $max_before = (int) $wpdb->get_var('SELECT COALESCE(MAX(id), 0) FROM ' . CJS_Inv_DB::t('items'));
            foreach (array_slice(array_values($needs), 0, self::MAX_BATCH) as $raw) {
                $need = self::clean($raw);
                if (!$need || !self::creatable($need) || !$need['fields']) {
                    $failed++;
                    continue;
                }
                try {
                    if (self::match($need, 1)) {
                        continue;
                    }
                    $id = CJS_Inv_Catalog::find_or_create_item((int) $need['category_id'], self::item_values_of($need));
                    if (is_wp_error($id) || !$id) {
                        $failed++;
                    } elseif ((int) $id > $max_before) {
                        $created++;
                    }
                } catch (Throwable $e) {
                    error_log('CJS need item could not be created: ' . $e->getMessage());
                    $failed++;
                }
            }
            return ['created' => $created, 'failed' => $failed];
        } catch (Throwable $e) {
            error_log('CJS needs create failed: ' . $e->getMessage());
            return $default;
        }
    }
}
