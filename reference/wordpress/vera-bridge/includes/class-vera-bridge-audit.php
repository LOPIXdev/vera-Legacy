<?php
defined( 'ABSPATH' ) || exit;

class VERA_Bridge_Audit {

	public static function log( $action, $target_type = null, $target_id = null, $metadata = [] ) {
		global $wpdb;

		if ( empty( $action ) ) {
			return;
		}

		$table = VERA_Bridge_DB::get_table_name( 'vera_audit_logs' );
		if ( ! $table ) {
			return;
		}

		// Verify table exists before inserting
		// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared
		if ( $wpdb->get_var( "SHOW TABLES LIKE '{$table}'" ) !== $table ) {
			return;
		}

		$actor_id = null;
		if ( function_exists( 'is_user_logged_in' ) && is_user_logged_in() ) {
			$uid = get_current_user_id();
			$actor_id = $uid > 0 ? $uid : null;
		}

		$ip_hash = null;
		if ( ! empty( $_SERVER['REMOTE_ADDR'] ) ) {
			$ip = filter_var( wp_unslash( $_SERVER['REMOTE_ADDR'] ), FILTER_VALIDATE_IP );
			if ( $ip ) {
				$ip_hash = hash( 'sha256', $ip . wp_salt( 'auth' ) );
			}
		}

		$ua_hash = null;
		if ( ! empty( $_SERVER['HTTP_USER_AGENT'] ) ) {
			$ua = wp_unslash( $_SERVER['HTTP_USER_AGENT'] );
			$ua_hash = hash( 'sha256', $ua . wp_salt( 'secure_auth' ) );
		}

		$metadata_json = null;
		if ( ! empty( $metadata ) && is_array( $metadata ) ) {
			$metadata_json = VERA_Bridge_Security::safe_json_encode( $metadata );
		}

		$wpdb->insert(
			$table,
			[
				'actor_wp_user_id' => $actor_id,
				'action'           => sanitize_text_field( $action ),
				'target_type'      => $target_type ? sanitize_text_field( $target_type ) : null,
				'target_id'        => $target_id ? sanitize_text_field( $target_id ) : null,
				'metadata_json'    => $metadata_json,
				'ip_hash'          => $ip_hash,
				'user_agent_hash'  => $ua_hash,
				'created_at'       => current_time( 'mysql', true ),
			],
			[ '%d', '%s', '%s', '%s', '%s', '%s', '%s', '%s' ]
		);
	}
}
