%% SPDX-License-Identifier: AGPL-3.0-or-later

-module(tetatet_nats_reply_bound_tests).
-typing([eqwalizer]).
-ifdef(TEST).
-include_lib("eunit/include/eunit.hrl").

-define(MAX_BYTES, 1048576).
-define(METHOD, <<"voice.get_voice_states_for_channel">>).

at_limit_test() ->
    Bin = binary:copy(<<"x">>, ?MAX_BYTES),
    ?assertEqual(Bin, gateway_nats_rpc_handler:bound_reply(?METHOD, Bin, ?MAX_BYTES)).

over_limit_test() ->
    Bin = binary:copy(<<"x">>, ?MAX_BYTES + 1),
    assert_too_large(gateway_nats_rpc_handler:bound_reply(?METHOD, Bin, ?MAX_BYTES)).

realistic_roster_test() ->
    Large = roster(4500),
    ?assert(byte_size(Large) > ?MAX_BYTES),
    assert_too_large(gateway_nats_rpc_handler:bound_reply(?METHOD, Large, ?MAX_BYTES)),
    Small = roster(25),
    ?assert(byte_size(Small) =< ?MAX_BYTES),
    ?assertEqual(Small, gateway_nats_rpc_handler:bound_reply(?METHOD, Small, ?MAX_BYTES)).

other_method_test() ->
    Bin = binary:copy(<<"x">>, ?MAX_BYTES + 1),
    ?assertEqual(
        Bin, gateway_nats_rpc_handler:bound_reply(<<"guild.get_data">>, Bin, ?MAX_BYTES)
    ).

assert_too_large(Bin) ->
    ?assertEqual(
        #{<<"ok">> => false, <<"error">> => <<"response_too_large">>}, json:decode(Bin)
    ).

roster(Count) ->
    Entries = [
        #{
            connection_id => integer_to_binary(I),
            user_id => <<"123456789012345678">>,
            channel_id => <<"123456789012345678">>,
            region_id => <<"region-123456789012345678901234567890">>,
            server_id => <<"server-123456789012345678901234567890">>,
            self_deaf => true, deaf => false, mute => true, suppress => false
        }
     || I <- lists:seq(1, Count)
    ],
    iolist_to_binary(
        json:encode(#{<<"ok">> => true, <<"result">> => #{<<"voice_states">> => Entries}})
    ).

-endif.
