<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Mappings {

	private static $instance = null;

	const ALLOWED_MAPPING_STATUSES = [
		'pending',
		'application_submitted',
		'profile_preparing',
		'code_ready',
		'linked',
		'frozen',
		'archived',
		'pending_backend_validation',
	];

	const ALLOWED_ACCESS_STATES = [
		'unknown',
		'no_access',
		'trial_active',
		'paid_active',
		'grace_period',
		'expired_readonly',
		'suspended',
	];

	const ALLOWED_WHATSAPP_LINK_STATES = [
		'unlinked',
		'pending',
		'linked',
	];

	public static function get_instance() {
		if ( null === self::$instance ) {
			self::$instance = new self();
		}
		return self::$instance;
	}

	private function __construct() {}

	public static function get_mapping_by_wp_user_id( $wp_user_id ) {
		global $wpdb;
		$table = VERA_Bridge_DB::get_table_name( 'vera_user_mappings' );
		if ( ! $table ) return null;
		return $wpdb->get_row(
			$wpdb->prepare(
				"SELECT * FROM `{$table}` WHERE wp_user_id = %d LIMIT 1", // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
				(int) $wp_user_id
			),
			ARRAY_A
		);
	}

	public static function get_mapping_by_vera_user_id( $vera_user_id ) {
		global $wpdb;
		$table = VERA_Bridge_DB::get_table_name( 'vera_user_mappings' );
		if ( ! $table ) return null;
		return $wpdb->get_row(
			$wpdb->prepare(
				"SELECT * FROM `{$table}` WHERE vera_user_id = %s LIMIT 1", // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
				sanitize_text_field( $vera_user_id )
			),
			ARRAY_A
		);
	}

	public static function get_all( $limit = 50 ) {
		global $wpdb;
		$table = VERA_Bridge_DB::get_table_name( 'vera_user_mappings' );
		if ( ! $table ) {
			return [];
		}

		$limit = max( 1, min( 500, absint( $limit ) ) );

		return $wpdb->get_results(
			$wpdb->prepare(
				"SELECT * FROM `{$table}` ORDER BY id DESC LIMIT %d", // phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
				$limit
			),
			ARRAY_A
		);
	}

	public static function upsert_mapping( $wp_user_id, $vera_user_id, $args = [] ) {
		global $wpdb;
		$table = VERA_Bridge_DB::get_table_name( 'vera_user_mappings' );
		if ( ! $table ) {
			return new WP_Error( 'no_table', 'Mappings table not found.' );
		}

		$wp_user_id   = (int) $wp_user_id;
		$vera_user_id = sanitize_text_field( trim( $vera_user_id ) );

		if ( ! VERA_Bridge_Client::is_valid_vera_user_id( $vera_user_id ) ) {
			return new WP_Error( 'invalid_vera_user_id', 'Invalid VERA user ID format.' );
		}

		$wp_user = get_userdata( $wp_user_id );
		if ( ! $wp_user ) {
			return new WP_Error( 'invalid_wp_user', 'WordPress user not found.' );
		}
		$email = $wp_user->user_email;

		$mapping_status      = sanitize_key( $args['mapping_status'] ?? 'pending' );
		$access_state        = sanitize_key( $args['access_state'] ?? 'unknown' );
		$whatsapp_link_state = sanitize_key( $args['whatsapp_link_state'] ?? 'unlinked' );

		if ( ! in_array( $mapping_status, self::ALLOWED_MAPPING_STATUSES, true ) ) {
			$mapping_status = 'pending';
		}
		if ( ! in_array( $access_state, self::ALLOWED_ACCESS_STATES, true ) ) {
			$access_state = 'unknown';
		}
		if ( ! in_array( $whatsapp_link_state, self::ALLOWED_WHATSAPP_LINK_STATES, true ) ) {
			$whatsapp_link_state = 'unlinked';
		}

		$linked_provider_masked = isset( $args['linked_provider_masked'] )
			? sanitize_text_field( $args['linked_provider_masked'] )
			: null;
		$active_grant_id = isset( $args['active_grant_id'] )
			? sanitize_text_field( $args['active_grant_id'] )
			: null;

		$now = current_time( 'mysql', true );

		$existing = self::get_mapping_by_wp_user_id( $wp_user_id );

		if ( $existing ) {
			// Check if another user already holds this vera_user_id
			if ( $existing['vera_user_id'] !== $vera_user_id ) {
				$conflict = self::get_mapping_by_vera_user_id( $vera_user_id );
				if ( $conflict && (int) $conflict['wp_user_id'] !== $wp_user_id ) {
					return new WP_Error( 'vera_user_id_conflict', 'This VERA user ID is already mapped to another WordPress user.' );
				}
			}

			$updated = $wpdb->update(
				$table,
				[
					'vera_user_id'           => $vera_user_id,
					'email'                  => $email,
					'mapping_status'         => $mapping_status,
					'access_state'           => $access_state,
					'whatsapp_link_state'    => $whatsapp_link_state,
					'linked_provider_masked' => $linked_provider_masked,
					'active_grant_id'        => $active_grant_id,
					'updated_at'             => $now,
				],
				[ 'wp_user_id' => $wp_user_id ],
				[ '%s', '%s', '%s', '%s', '%s', '%s', '%s', '%s' ],
				[ '%d' ]
			);

			if ( false === $updated ) {
				return new WP_Error( 'db_update_failed', 'Database update failed: ' . $wpdb->last_error );
			}

			return (int) $existing['id'];
		}

		// Check vera_user_id uniqueness before insert
		$conflict = self::get_mapping_by_vera_user_id( $vera_user_id );
		if ( $conflict ) {
			return new WP_Error( 'vera_user_id_conflict', 'This VERA user ID is already mapped to another WordPress user.' );
		}

		$inserted = $wpdb->insert(
			$table,
			[
				'wp_user_id'             => $wp_user_id,
				'vera_user_id'           => $vera_user_id,
				'email'                  => $email,
				'mapping_status'         => $mapping_status,
				'access_state'           => $access_state,
				'whatsapp_link_state'    => $whatsapp_link_state,
				'linked_provider_masked' => $linked_provider_masked,
				'active_grant_id'        => $active_grant_id,
				'created_at'             => $now,
				'updated_at'             => $now,
			],
			[ '%d', '%s', '%s', '%s', '%s', '%s', '%s', '%s', '%s', '%s' ]
		);

		if ( ! $inserted ) {
			return new WP_Error( 'db_insert_failed', 'Database insert failed: ' . $wpdb->last_error );
		}

		return (int) $wpdb->insert_id;
	}

	public static function sync_from_backend( $mapping_row, $backend_status ) {
		if ( empty( $mapping_row ) || ! is_array( $backend_status ) ) {
			return false;
		}
		$wp_user_id   = (int) $mapping_row['wp_user_id'];
		$vera_user_id = $mapping_row['vera_user_id'];

		return self::upsert_mapping(
			$wp_user_id,
			$vera_user_id,
			array_merge(
				[
					'mapping_status' => sanitize_key( $mapping_row['mapping_status'] ?? 'pending' ),
				],
				self::extract_backend_sync_fields( $backend_status )
			)
		);
	}

	public static function extract_backend_sync_fields( array $backend_status ) {
		$whatsapp = $backend_status['whatsapp'] ?? [];

		return [
			'access_state'           => self::map_backend_access_state( $backend_status['access'] ?? [] ),
			'whatsapp_link_state'    => self::map_backend_whatsapp_link_state( $whatsapp ),
			'linked_provider_masked' => ! empty( $whatsapp['providerMasked'] ) ? sanitize_text_field( $whatsapp['providerMasked'] ) : null,
			'active_grant_id'        => self::extract_safe_active_grant_id( $backend_status ),
		];
	}

	public static function map_backend_access_state( array $access ) {
		$backend_access_status = sanitize_key( $access['status'] ?? 'unknown' );
		$backend_plan          = sanitize_key( $access['plan'] ?? '' );

		if ( 'active' === $backend_access_status ) {
			return 'paid' === $backend_plan ? 'paid_active' : 'trial_active';
		}

		$status_map = [
			'expired'   => 'expired_readonly',
			'scheduled' => 'no_access',
			'none'      => 'no_access',
			'unknown'   => 'unknown',
			'unlinked'  => 'unknown',
		];

		return $status_map[ $backend_access_status ] ?? 'unknown';
	}

	public static function map_backend_whatsapp_link_state( array $whatsapp ) {
		return ! empty( $whatsapp['linked'] ) ? 'linked' : 'unlinked';
	}

	public static function extract_safe_active_grant_id( array $backend_status ) {
		$grant_id = null;

		if ( ! empty( $backend_status['access']['activeGrantId'] ) ) {
			$grant_id = $backend_status['access']['activeGrantId'];
		} elseif ( ! empty( $backend_status['access']['grantId'] ) ) {
			$grant_id = $backend_status['access']['grantId'];
		}

		if ( ! is_string( $grant_id ) || ! preg_match( '/^[A-Za-z0-9_-]{1,64}$/', $grant_id ) ) {
			return null;
		}

		return sanitize_text_field( $grant_id );
	}

	public static function mask_grant_id( $grant_id ) {
		if ( empty( $grant_id ) || ! is_string( $grant_id ) ) {
			return '—';
		}

		return VERA_Bridge_Security::mask_string( $grant_id, 4 );
	}

	public static function count_by_status() {
		global $wpdb;
		$table = VERA_Bridge_DB::get_table_name( 'vera_user_mappings' );
		if ( ! $table ) return [];

		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		$rows = $wpdb->get_results( "SELECT mapping_status, COUNT(*) AS cnt FROM `{$table}` GROUP BY mapping_status", ARRAY_A );
		$counts = [];
		foreach ( self::ALLOWED_MAPPING_STATUSES as $st ) {
			$counts[ $st ] = 0;
		}
		if ( $rows ) {
			foreach ( $rows as $row ) {
				$counts[ $row['mapping_status'] ] = (int) $row['cnt'];
			}
		}
		return $counts;
	}

	public static function count_by_access_state() {
		global $wpdb;
		$table = VERA_Bridge_DB::get_table_name( 'vera_user_mappings' );
		if ( ! $table ) return [];

		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		$rows = $wpdb->get_results( "SELECT access_state, COUNT(*) AS cnt FROM `{$table}` GROUP BY access_state", ARRAY_A );
		$counts = [];
		foreach ( self::ALLOWED_ACCESS_STATES as $st ) {
			$counts[ $st ] = 0;
		}
		if ( $rows ) {
			foreach ( $rows as $row ) {
				$counts[ $row['access_state'] ] = (int) $row['cnt'];
			}
		}
		return $counts;
	}
}
