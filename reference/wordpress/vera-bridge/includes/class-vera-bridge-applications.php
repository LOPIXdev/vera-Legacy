<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Applications {

	const ALLOWED_STATUSES = [
		'draft',
		'submitted',
		'in_review',
		'profile_preparing',
		'code_ready',
		'rejected',
		'archived',
	];

	/**
	 * Get the most recent application for a WP user.
	 */
	public static function get_by_wp_user_id( $wp_user_id ) {
		global $wpdb;
		$wp_user_id = absint( $wp_user_id );
		if ( ! $wp_user_id ) {
			return null;
		}
		$table = VERA_Bridge_DB::get_table_name( 'vera_applications' );
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		return $wpdb->get_row(
			$wpdb->prepare( "SELECT * FROM `{$table}` WHERE wp_user_id = %d ORDER BY id DESC LIMIT 1", $wp_user_id ),
			ARRAY_A
		);
	}

	/**
	 * Get a single application by ID.
	 */
	public static function get_by_id( $id ) {
		global $wpdb;
		$id = absint( $id );
		if ( ! $id ) {
			return null;
		}
		$table = VERA_Bridge_DB::get_table_name( 'vera_applications' );
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		return $wpdb->get_row(
			$wpdb->prepare( "SELECT * FROM `{$table}` WHERE id = %d LIMIT 1", $id ),
			ARRAY_A
		);
	}

	/**
	 * Get all applications ordered by newest first.
	 */
	public static function get_all( $limit = 50 ) {
		global $wpdb;
		$limit = max( 1, min( 500, absint( $limit ) ) );
		$table = VERA_Bridge_DB::get_table_name( 'vera_applications' );
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		return $wpdb->get_results(
			$wpdb->prepare( "SELECT * FROM `{$table}` ORDER BY id DESC LIMIT %d", $limit ),
			ARRAY_A
		);
	}

	/**
	 * Count applications grouped by status.
	 */
	public static function count_by_status() {
		global $wpdb;
		$table = VERA_Bridge_DB::get_table_name( 'vera_applications' );
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		$rows = $wpdb->get_results( "SELECT application_status, COUNT(*) as cnt FROM `{$table}` GROUP BY application_status", ARRAY_A );
		$out  = [];
		if ( $rows ) {
			foreach ( $rows as $r ) {
				$out[ $r['application_status'] ] = (int) $r['cnt'];
			}
		}
		return $out;
	}

	/**
	 * Insert or update an application for a WP user.
	 * Returns int application ID on success, or WP_Error on failure.
	 * Enforces one active application per wp_user_id (upsert on existing row).
	 */
	public static function upsert( $wp_user_id, $email, array $payload, $status = 'submitted' ) {
		global $wpdb;
		$wp_user_id = absint( $wp_user_id );
		if ( ! $wp_user_id ) {
			return new WP_Error( 'invalid_user', 'Geçersiz kullanıcı.' );
		}
		$email = sanitize_email( $email );
		if ( ! $email ) {
			return new WP_Error( 'invalid_email', 'Geçersiz e-posta.' );
		}
		if ( ! in_array( $status, self::ALLOWED_STATUSES, true ) ) {
			$status = 'submitted';
		}

		$sanitized = self::sanitize_payload( $payload );
		$valid      = self::validate_payload( $sanitized );
		if ( is_wp_error( $valid ) ) {
			return $valid;
		}

		$payload_json = VERA_Bridge_Security::safe_json_encode( $sanitized );
		if ( null === $payload_json ) {
			return new WP_Error( 'json_error', 'Veri kodlanamadı.' );
		}

		$table    = VERA_Bridge_DB::get_table_name( 'vera_applications' );
		$existing = self::get_by_wp_user_id( $wp_user_id );
		$now      = current_time( 'mysql', true );

		if ( $existing ) {
			$app_id = (int) $existing['id'];
			$wpdb->update(
				$table,
				[
					'email'              => $email,
					'application_status' => $status,
					'payload_json'       => $payload_json,
					'updated_at'         => $now,
				],
				[ 'id' => $app_id ],
				[ '%s', '%s', '%s', '%s' ],
				[ '%d' ]
			);
			return $app_id;
		}

		$wpdb->insert(
			$table,
			[
				'wp_user_id'         => $wp_user_id,
				'email'              => $email,
				'application_status' => $status,
				'payload_json'       => $payload_json,
				'created_at'         => $now,
				'updated_at'         => $now,
			],
			[ '%d', '%s', '%s', '%s', '%s', '%s' ]
		);
		$new_id = $wpdb->insert_id;
		return $new_id ? (int) $new_id : new WP_Error( 'db_error', 'Başvuru kaydedilemedi.' );
	}

	/**
	 * Admin: update status and admin notes on an existing application.
	 */
	public static function admin_update( $app_id, $new_status, $admin_notes ) {
		global $wpdb;
		$app_id = absint( $app_id );
		if ( ! $app_id ) {
			return new WP_Error( 'invalid_id', 'Geçersiz başvuru ID.' );
		}
		if ( ! in_array( $new_status, self::ALLOWED_STATUSES, true ) ) {
			return new WP_Error( 'invalid_status', 'Geçersiz durum.' );
		}
		$admin_notes = sanitize_textarea_field( $admin_notes );
		$table       = VERA_Bridge_DB::get_table_name( 'vera_applications' );
		$result      = $wpdb->update(
			$table,
			[
				'application_status' => $new_status,
				'admin_notes'        => $admin_notes,
				'updated_at'         => current_time( 'mysql', true ),
			],
			[ 'id' => $app_id ],
			[ '%s', '%s', '%s' ],
			[ '%d' ]
		);
		if ( false === $result ) {
			return new WP_Error( 'db_error', 'Güncelleme başarısız.' );
		}
		return true;
	}

	/**
	 * Mask a WhatsApp/phone number for safe display — shows only last 4 chars.
	 */
	public static function mask_whatsapp( $number ) {
		if ( empty( $number ) || ! is_string( $number ) ) {
			return '—';
		}
		$clean = preg_replace( '/[^0-9+]/', '', $number );
		if ( empty( $clean ) ) {
			return '—';
		}
		return VERA_Bridge_Security::mask_string( $clean, 4 );
	}

	/**
	 * Decode a payload JSON string safely. Returns array or [].
	 */
	public static function decode_payload( $payload_json ) {
		if ( empty( $payload_json ) ) {
			return [];
		}
		$decoded = json_decode( $payload_json, true );
		return is_array( $decoded ) ? $decoded : [];
	}

	// ---------------------------------------------------------------------------
	// Private helpers
	// ---------------------------------------------------------------------------

	private static function sanitize_payload( array $raw ) {
		return [
			'full_name'                 => sanitize_text_field( $raw['full_name'] ?? '' ),
			'age'                       => absint( $raw['age'] ?? 0 ),
			'height_cm'                 => absint( $raw['height_cm'] ?? 0 ),
			'current_weight_kg'         => absint( $raw['current_weight_kg'] ?? 0 ),
			'target_weight_kg'          => absint( $raw['target_weight_kg'] ?? 0 ),
			'goal_type'                 => sanitize_key( $raw['goal_type'] ?? '' ),
			'activity_level'            => sanitize_key( $raw['activity_level'] ?? '' ),
			'diet_preferences'          => sanitize_textarea_field( $raw['diet_preferences'] ?? '' ),
			'allergies_or_restrictions' => sanitize_textarea_field( $raw['allergies_or_restrictions'] ?? '' ),
			'typical_meal_pattern'      => sanitize_textarea_field( $raw['typical_meal_pattern'] ?? '' ),
			'sleep_routine'             => sanitize_textarea_field( $raw['sleep_routine'] ?? '' ),
			'whatsapp_number'           => sanitize_text_field( $raw['whatsapp_number'] ?? '' ),
			'notes'                     => sanitize_textarea_field( $raw['notes'] ?? '' ),
			'consent'                   => ! empty( $raw['consent'] ),
		];
	}

	private static function validate_payload( array $data ) {
		$errors = new WP_Error();

		if ( empty( $data['full_name'] ) ) {
			$errors->add( 'full_name', 'Ad soyad gereklidir.' );
		}
		if ( $data['age'] < 13 || $data['age'] > 100 ) {
			$errors->add( 'age', 'Yaş 13–100 arasında olmalıdır.' );
		}
		if ( $data['height_cm'] < 100 || $data['height_cm'] > 230 ) {
			$errors->add( 'height_cm', 'Boy 100–230 cm arasında olmalıdır.' );
		}
		if ( $data['current_weight_kg'] < 30 || $data['current_weight_kg'] > 250 ) {
			$errors->add( 'current_weight_kg', 'Mevcut kilo 30–250 kg arasında olmalıdır.' );
		}
		if ( $data['target_weight_kg'] < 30 || $data['target_weight_kg'] > 250 ) {
			$errors->add( 'target_weight_kg', 'Hedef kilo 30–250 kg arasında olmalıdır.' );
		}

		$valid_goals = [ 'lose_weight', 'maintain_weight', 'gain_weight', 'improve_habits' ];
		if ( ! in_array( $data['goal_type'], $valid_goals, true ) ) {
			$errors->add( 'goal_type', 'Geçerli bir hedef türü seçin.' );
		}

		$valid_activity = [ 'low', 'medium', 'high' ];
		if ( ! in_array( $data['activity_level'], $valid_activity, true ) ) {
			$errors->add( 'activity_level', 'Geçerli bir aktivite seviyesi seçin.' );
		}

		if ( empty( $data['consent'] ) ) {
			$errors->add( 'consent', 'Devam etmek için onay vermeniz gereklidir.' );
		}

		return $errors->has_errors() ? $errors : true;
	}
}
