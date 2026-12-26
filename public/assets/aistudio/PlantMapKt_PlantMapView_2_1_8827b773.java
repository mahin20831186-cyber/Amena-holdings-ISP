package com.duelcomm.dc_olt.plant.ui;

import kotlin.Metadata;
import kotlin.ResultKt;
import kotlin.Unit;
import kotlin.coroutines.Continuation;
import kotlin.coroutines.intrinsics.IntrinsicsKt;
import kotlin.coroutines.jvm.internal.DebugMetadata;
import kotlin.coroutines.jvm.internal.SuspendLambda;
import kotlin.jvm.functions.Function2;
import kotlinx.coroutines.CoroutineScope;
import ovh.plrapps.mapcompose.api.LayerApiKt;
import ovh.plrapps.mapcompose.core.TileStreamProvider;
import ovh.plrapps.mapcompose.ui.state.MapState;

/* compiled from: PlantMap.kt */
@Metadata(d1 = {"\u0000\n\n\u0000\n\u0002\u0010\u0002\n\u0002\u0018\u0002\u0010\u0000\u001a\u00020\u0001*\u00020\u0002H\n"}, d2 = {"<anonymous>", "", "Lkotlinx/coroutines/CoroutineScope;"}, k = 3, mv = {2, 4, 0}, xi = 1328)
@DebugMetadata(c = "com.duelcomm.dc_olt.plant.ui.PlantMapKt$PlantMapView$2$1", f = "PlantMap.kt", i = {}, l = {}, m = "invokeSuspend", n = {}, nl = {}, s = {}, v = 2)
/* loaded from: classes4.dex */
final class PlantMapKt$PlantMapView$2$1 extends SuspendLambda implements Function2<CoroutineScope, Continuation<? super Unit>, Object> {
    final /* synthetic */ MapBase $base;
    final /* synthetic */ PlantMap $map;
    int label;

    /* JADX WARN: 'super' call moved to the top of the method (can break code semantics) */
    PlantMapKt$PlantMapView$2$1(PlantMap plantMap, MapBase mapBase, Continuation<? super PlantMapKt$PlantMapView$2$1> continuation) {
        super(2, continuation);
        this.$map = plantMap;
        this.$base = mapBase;
    }

    @Override // kotlin.coroutines.jvm.internal.BaseContinuationImpl
    public final Continuation<Unit> create(Object obj, Continuation<?> continuation) {
        return new PlantMapKt$PlantMapView$2$1(this.$map, this.$base, continuation);
    }

    @Override // kotlin.jvm.functions.Function2
    public final Object invoke(CoroutineScope coroutineScope, Continuation<? super Unit> continuation) {
        return ((PlantMapKt$PlantMapView$2$1) create(coroutineScope, continuation)).invokeSuspend(Unit.INSTANCE);
    }

    @Override // kotlin.coroutines.jvm.internal.BaseContinuationImpl
    public final Object invokeSuspend(Object obj) {
        TileStreamProvider tileProvider;
        IntrinsicsKt.getCOROUTINE_SUSPENDED();
        if (this.label != 0) {
            throw new IllegalStateException("call to 'resume' before 'invoke' with coroutine");
        }
        ResultKt.throwOnFailure(obj);
        LayerApiKt.removeAllLayers(this.$map.getState());
        for (TileLayer tileLayer : this.$base.getLayers()) {
            MapState state = this.$map.getState();
            tileProvider = PlantMapKt.tileProvider(tileLayer);
            LayerApiKt.addLayer$default(state, tileProvider, tileLayer.getOpacity(), null, 4, null);
        }
        return Unit.INSTANCE;
    }
}
